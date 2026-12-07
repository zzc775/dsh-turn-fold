import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Config, apply, VERSION, inject } from '../index.js'
import { readSettings } from '../settings.js'

/**
 * A minimal Cordis-like context.
 *
 * `effect` runs its callback immediately, the way Cordis does — a plugin that
 * registers work inside an effect must see that work happen at load time.
 */
function mockContext() {
  const listeners = []
  const routes = []
  const tools = []
  const disposers = []

  const effect = callback => {
    const dispose = callback()
    if (typeof dispose === 'function') disposers.push(dispose)
    return () => {}
  }

  const context = {
    llm: { listProviders: () => [], stream: () => { throw new Error('unused') } },
    compaction: undefined,
    effect,
    on(name, handler, options) { listeners.push({ name, handler, options }); return () => {} },
    inject(names, callback) {
      callback({
        connection: { fetch: { register(route) { routes.push(route); return () => {} } } },
        tools: { register(tool) { tools.push(tool); return () => {} } },
        effect,
      })
    },
    logger: { info() {}, warn() {}, error() {} },
  }
  return { context, listeners, routes, tools, disposers }
}

const resolve = config => Config(config)

test('the plugin declares the llm injection', () => {
  assert.deepEqual([...inject], ['llm'])
})

test('the config schema resolves an empty object to the documented defaults', () => {
  const settings = readSettings(resolve({}))
  assert.equal(settings.enabled, true)
  assert.equal(settings.placement, '')
  assert.equal(settings.keepRecentUnits, 12)
  assert.equal(settings.overhead, 0.02)
  assert.equal(settings.retryOnLimitError, true)
  assert.equal(settings.maxLimitRetries, 2)
  assert.equal(settings.diagnostics, true)
})

test('the config schema accepts every declared placement', () => {
  for (const placement of ['', 'stream', 'egress', 'off']) {
    assert.equal(readSettings(resolve({ placement })).placement, placement)
  }
})

test('the config schema rejects an undeclared placement', () => {
  assert.throws(() => resolve({ placement: 'sideways' }))
})

test('the config schema clamps numeric bounds', () => {
  assert.throws(() => resolve({ keepRecentUnits: -1 }))
  assert.throws(() => resolve({ overhead: 2 }))
  assert.throws(() => resolve({ maxLimitRetries: 9 }))
})

test('the plugin registers exactly one llm/stream listener', () => {
  const { context, listeners } = mockContext()
  apply(context, resolve({}))
  const stream = listeners.filter(listener => listener.name === 'llm/stream')
  assert.equal(stream.length, 1)
  assert.equal(stream[0].options?.global, true)
})

test('the plugin registers the status route and the compressor tool', () => {
  const { context, routes, tools } = mockContext()
  apply(context, resolve({}))
  assert.ok(routes.some(route => route.path === '/api/dsh-turn-fold/status'))
  assert.ok(routes.some(route => route.path === '/api/dsh-turn-fold/adapters/billion-context'))
  assert.ok(tools.some(tool => tool.name === 'turnfold_compressor'))
})

test('a disabled plugin passes every request straight through', () => {
  const { context, listeners } = mockContext()
  apply(context, resolve({ enabled: false }))
  const listener = listeners.find(entry => entry.name === 'llm/stream')
  let nextCalled = false
  const result = listener.handler({ messages: [] }, () => { nextCalled = true; return 'next' })
  assert.equal(nextCalled, true)
  assert.equal(result, 'next')
})

test('an auxiliary compaction request passes straight through', () => {
  const { context, listeners } = mockContext()
  apply(context, resolve({}))
  const listener = listeners.find(entry => entry.name === 'llm/stream')
  let nextCalled = false
  listener.handler({ purpose: 'compaction', messages: [] }, () => { nextCalled = true; return 'next' })
  assert.equal(nextCalled, true)
})

test('an already-applied request is not folded again', () => {
  const { context, listeners } = mockContext()
  apply(context, resolve({}))
  const listener = listeners.find(entry => entry.name === 'llm/stream')
  const applied = { [Symbol.for('dsh.turn-fold.applied.v2')]: true, messages: [] }
  let nextCalled = false
  listener.handler(applied, () => { nextCalled = true; return 'next' })
  assert.equal(nextCalled, true)
})

test('the plugin version is reported', () => {
  assert.match(VERSION, /^2\./)
})

test('the status route reports placement and compressor state', async () => {
  const { context, routes } = mockContext()
  apply(context, resolve({}))
  const route = routes.find(entry => entry.path === '/api/dsh-turn-fold/status')
  const body = await (await route.fetch()).json()
  assert.equal(body.version, VERSION)
  assert.ok(['stream', 'egress', 'off'].includes(body.placement))
  assert.equal(body.compressors.internal, false)
  assert.equal(body.settings.overhead, 0.02)
})

test('the status route never leaks message text', async () => {
  const { context, routes, listeners } = mockContext()
  apply(context, resolve({}))
  const listener = listeners.find(entry => entry.name === 'llm/stream')
  listener.handler({ messages: [{ role: 'user', content: [{ type: 'text', text: 'secret' }] }] }, () => 'next')
  const route = routes.find(entry => entry.path === '/api/dsh-turn-fold/status')
  const text = JSON.stringify(await (await route.fetch()).json())
  assert.equal(text.includes('secret'), false)
})

test('applying the plugin registers cleanup effects', () => {
  const { context, disposers } = mockContext()
  apply(context, resolve({}))
  assert.ok(disposers.length >= 2, 'diagnostics and adapter disposal must be registered')
})

test('the real plugin entry retries a turn cap below its proactive threshold', async () => {
  const { context, listeners, disposers } = mockContext()
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'original task' }] },
    ...Array.from({ length: 8 }, (_, index) => ({
      role: 'assistant', content: [{ type: 'text', text: `answer ${index} ${'x'.repeat(1000)}` }],
    })),
    { role: 'user', content: [{ type: 'text', text: 'latest instruction' }] },
  ]
  const dispatched = []
  context.llm.stream = async function* (options) {
    dispatched.push(options)
    yield { type: 'text', text: 'recovered' }
    yield { type: 'finish', reason: { kind: 'completed' } }
  }
  try {
    apply(context, resolve({ foldAtUnits: 60, keepRecentUnits: 12, autoRegister: false }))
    const listener = listeners.find(entry => entry.name === 'llm/stream')
    const chunks = []
    for await (const chunk of listener.handler({ provider: 'p', messages }, async function* () {
      yield { type: 'usage', inputTokens: 100 }
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'session_turn_limit_exceeded' } } }
    })) chunks.push(chunk)
    assert.equal(dispatched.length, 1)
    assert.ok(dispatched[0].messages.filter(message => message.role === 'assistant').length < 8)
    assert.equal(chunks.at(-1).reason.kind, 'completed')
    assert.equal(chunks.some(chunk => chunk.type === 'finish' && chunk.reason.kind === 'error'), false)
    assert.equal(chunks.some(chunk => chunk.type === 'usage'), false, 'discard failed-attempt usage')
  } finally { for (const dispose of disposers.reverse()) await dispose() }
})

test('off placement passes through without dispatching a folded request', async () => {
  const { context, listeners, disposers } = mockContext()
  try {
    apply(context, resolve({ placement: 'off', autoRegister: false }))
    const listener = listeners.find(entry => entry.name === 'llm/stream')
    assert.equal(listener.handler({ messages: [] }, () => 'original'), 'original')
  } finally { for (const dispose of disposers.reverse()) await dispose() }
})

test('unavailable egress never rewrites history ahead of the compressor', async () => {
  const { context, listeners, disposers } = mockContext()
  try {
    apply(context, resolve({ placement: 'egress', autoRegister: false }))
    const listener = listeners.find(entry => entry.name === 'llm/stream')
    const messages = Array.from({ length: 100 }, () => ({ role: 'assistant', content: [{ type: 'text', text: 'history' }] }))
    assert.equal(listener.handler({ messages }, () => 'original'), 'original')
  } finally { for (const dispose of disposers.reverse()) await dispose() }
})
