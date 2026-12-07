import { test } from 'node:test'
import assert from 'node:assert/strict'

import { foldMessages, guardStream, APPLIED } from '../placement/stream.js'
import { byteGuard } from '../core/guard.js'
import { readSettings } from '../settings.js'

const big = n => 'x'.repeat(n)

/** A core-protocol history with `n` assistant turns plus a trailing instruction. */
function coreMessages(n, size = 4000) {
  const out = [
    { role: 'system', content: [{ type: 'text', text: 'sys' }], source: { kind: 'system-prompt' }, id: 's' },
    { role: 'user', content: [{ type: 'text', text: 'task' }], source: { kind: 'user' }, id: 'u0' },
  ]
  for (let i = 0; i < n; i++) {
    out.push({
      role: 'assistant',
      content: [{ type: 'text', text: `answer ${i} ${big(size)}` }, { type: 'tool-call', id: `c${i}`, name: 'f', arguments: '{}' }],
      source: { kind: 'model', provider: 'p', model: 'm' },
      id: `a${i}`,
    })
    out.push({
      role: 'tool', content: [{ type: 'text', text: 'ok' }],
      source: { kind: 'tool', callId: `c${i}` }, toolCallId: `c${i}`, id: `t${i}`,
    })
  }
  out.push({ role: 'user', content: [{ type: 'text', text: 'latest instruction' }], source: { kind: 'user' }, id: 'u1' })
  return out
}

/** Minimal chunk stream: one text chunk, then a finish chunk. */
async function* finishStream(reason = { kind: 'completed' }) {
  yield { type: 'text', text: 'hello' }
  yield { type: 'finish', reason }
}

/** Minimal chunk stream that fails before emitting anything visible. */
async function* failStream(code) {
  yield { type: 'finish', reason: { kind: 'error', failure: { code, message: code } } }
}

const settings = readSettings({ foldAtUnits: 6, keepRecentUnits: 1 })

// ── folding ───────────────────────────────────────────────────────────────

test('folding core messages reduces turns', () => {
  const result = foldMessages(coreMessages(8), { foldAtUnits: 6, keepRecentUnits: 1 })
  assert.equal(result.rejected, undefined, `unexpected rejection: ${result.rejected}`)
  assert.ok(result.stats.afterUnits < result.stats.beforeUnits)
})

test('folding never mutates the input messages', () => {
  const messages = coreMessages(8)
  const snapshot = JSON.stringify(messages)
  foldMessages(messages, { foldAtUnits: 6, keepRecentUnits: 1 })
  assert.equal(JSON.stringify(messages), snapshot)
})

test('the first and last user messages survive', () => {
  const result = foldMessages(coreMessages(8), { foldAtUnits: 6, keepRecentUnits: 1 })
  const texts = result.messages.filter(m => m.role === 'user').map(m => m.content[0].text)
  assert.ok(texts.includes('task'))
  assert.ok(texts.includes('latest instruction'))
})

test('system messages are never folded', () => {
  const result = foldMessages(coreMessages(8), { foldAtUnits: 6, keepRecentUnits: 1 })
  assert.ok(result.messages.some(m => m.role === 'system'))
})

test('every surviving tool call keeps its result', () => {
  const result = foldMessages(coreMessages(8), { foldAtUnits: 6, keepRecentUnits: 1 })
  const calls = new Set()
  const results = new Set()
  for (const message of result.messages) {
    for (const block of message.content ?? []) if (block.type === 'tool-call') calls.add(block.id)
    if (message.role === 'tool') results.add(message.toolCallId)
  }
  assert.deepEqual([...calls].sort(), [...results].sort())
})

test('an empty message list is refused', () => {
  assert.equal(foldMessages([]).rejected, 'no-messages')
  assert.equal(foldMessages(undefined).rejected, 'no-messages')
})

test('an auxiliary compaction call is never folded', () => {
  assert.equal(foldMessages(coreMessages(8), { foldAtUnits: 6, purpose: 'compaction' }).rejected, 'auxiliary-compaction')
})

test('the byte guard refuses a fold that grows the payload', () => {
  // Exercised directly: with a shared archive stream a real fold shrinks, so
  // the guard is verified against its own contract rather than a contrived body.
  assert.equal(byteGuard(1000, 1001, 0.02), null)
  assert.equal(byteGuard(1000, 1020, 0.02), null)
  assert.equal(byteGuard(1000, 1021, 0.02), 'byte-growth')
  assert.equal(byteGuard(1000, 1000, 0), null)
  assert.equal(byteGuard(1000, 1001, 0), 'byte-growth')
})

// ── stream guarding ───────────────────────────────────────────────────────

const hostOf = onStream => ({ llm: { stream: onStream } })

async function collect(iterable) {
  const out = []
  for await (const chunk of iterable) out.push(chunk)
  return out
}

test('a folded request is dispatched through the llm service, marked as applied', async () => {
  let seen
  const host = hostOf(options => {
    seen = options
    return finishStream()
  })
  const chunks = await collect(guardStream(host, settings, { messages: coreMessages(8) }, () => finishStream(), undefined))
  assert.ok(seen, 'host.llm.stream must be used for a folded request')
  assert.equal(seen[APPLIED], true)
  assert.ok(seen.messages.length < coreMessages(8).length)
  assert.equal(chunks.at(-1).type, 'finish')
})

test('an unfoldable request goes straight to next()', async () => {
  let usedHost = false
  const host = hostOf(() => { usedHost = true; return finishStream() })
  await collect(guardStream(host, settings, { messages: [] }, () => finishStream(), undefined))
  assert.equal(usedHost, false)
})

test('a turn-limit failure deepens the fold and retries', async () => {
  let calls = 0
  const host = hostOf(() => {
    calls++
    return calls === 1 ? failStream('session_turn_limit_exceeded') : finishStream()
  })
  const events = []
  const chunks = await collect(guardStream(
    host,
    readSettings({ foldAtUnits: 6, keepRecentUnits: 8, maxLimitRetries: 2 }),
    { messages: coreMessages(12) },
    () => finishStream(),
    (name, fields) => events.push({ name, fields }),
  ))
  assert.equal(calls, 2, 'the retry must re-dispatch through the llm service')
  assert.equal(chunks.at(-1).type, 'finish')
  assert.ok(events.some(e => e.name === 'retries'))
  assert.ok(events.some(e => e.name === 'recoveries'))
})

test('a context-window failure does not trigger the turn retry', async () => {
  let calls = 0
  const host = hostOf(() => { calls++; return failStream('context_length_exceeded') })
  const chunks = await collect(guardStream(
    host, settings, { messages: coreMessages(8) }, () => finishStream(), undefined,
  ))
  assert.equal(calls, 1, 'a window error must not be retried')
  assert.equal(chunks.at(-1).reason.kind, 'error')
})

test('no retry happens once the model has produced visible output', async () => {
  let calls = 0
  const host = hostOf(() => {
    calls++
    return (async function* () {
      yield { type: 'text', text: 'partial' }
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'session_turn_limit_exceeded', message: 'x' } } }
    })()
  })
  await collect(guardStream(host, settings, { messages: coreMessages(8) }, () => finishStream(), undefined))
  assert.equal(calls, 1, 'a partial response must never be re-sent')
})

test('retries stop at maxLimitRetries', async () => {
  let calls = 0
  const host = hostOf(() => { calls++; return failStream('session_turn_limit_exceeded') })
  await collect(guardStream(
    host,
    readSettings({ foldAtUnits: 6, keepRecentUnits: 8, maxLimitRetries: 1 }),
    { messages: coreMessages(12) },
    () => finishStream(),
    undefined,
  ))
  assert.equal(calls, 2, 'one initial attempt plus one retry')
})

test('usage chunks are buffered until the first visible chunk', async () => {
  const host = hostOf(() => (async function* () {
    yield { type: 'usage', tokens: 1 }
    yield { type: 'text', text: 'hi' }
    yield { type: 'finish', reason: { kind: 'completed' } }
  })())
  const chunks = await collect(guardStream(host, settings, { messages: coreMessages(8) }, () => finishStream(), undefined))
  assert.equal(chunks[0].type, 'usage')
  assert.equal(chunks[1].type, 'text')
})
