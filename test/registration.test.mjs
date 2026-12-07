import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createBillionContextAdapter } from '../adapters/billion-context.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BUNDLE = resolve(ROOT, 'placement/egress-standalone.mjs')

/** A temp bili workspace whose source is the REAL generated bundle. */
function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'turnfold-real-'))
  const directory = join(root, 'billion-context')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'billion-context.json'), '{}\n', 'utf8')
  return { root, directory, configPath: join(directory, 'billion-context.json') }
}

const settingsOf = (over = {}) => ({
  enabled: true, foldAtUnits: 60, keepRecentUnits: 12, foldCompletedReplay: false, replayUpstreamOrigins: [], overhead: 0.02, ...over,
})

const adapterFor = space => createBillionContextAdapter({
  env: { XDG_CONFIG_HOME: space.root },
  home: space.root,
  cwd: space.root,
  sourcePath: BUNDLE,
})

const big = n => 'x'.repeat(n)

function responsesBody(n = 62, size = 4000) {
  return {
    model: 'm',
    input: [
      { type: 'message', role: 'user', content: 'task' },
      ...Array.from({ length: n }, (_, i) => ([
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `answer ${i} ${big(size)}` }] },
        { type: 'function_call', call_id: `c${i}`, name: 'f', arguments: '{}' },
        { type: 'function_call_output', call_id: `c${i}`, output: 'ok' },
      ])).flat(),
      { type: 'message', role: 'user', content: 'latest instruction' },
    ],
  }
}

function replayBody() {
  const body = responsesBody(62, 1000)
  let index = 0
  body.input = body.input.flatMap(item => item.role === 'assistant' ? [{
    type: 'reasoning', id: 'reasoning_' + index, status: 'completed',
    summary: [{ type: 'summary_text', text: 'VISIBLE_SUMMARY_' + index }],
    encrypted_content: 'PRIVATE_REPLAY_' + index++ + '_' + big(600),
  }, item] : [item])
  return body
}

async function registeredTransform(space) {
  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  const modulePath = resolve(space.directory, config.egressTransforms[0].module)
  return (await import(pathToFileURL(modulePath).href)).default
}

test('the real bundle can be registered and then imported by the host', async () => {
  const space = workspace()
  const result = await adapterFor(space).run('configure', settingsOf())
  assert.equal(result.status, 200, `configure failed: ${JSON.stringify(result.body)}`)
  assert.equal(result.body.moduleVerified, true)

  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  const [entry] = config.egressTransforms
  const modulePath = resolve(space.directory, entry.module)

  // This is what bili does: a bare dynamic import of the configured path.
  const module = await import(pathToFileURL(modulePath).href)
  assert.equal(module.default.id, 'turnfold')
  assert.equal(typeof module.default.transform, 'function')
})

test('the registered module folds a request when imported by bili', async () => {
  const space = workspace()
  await adapterFor(space).run('configure', settingsOf())
  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  const modulePath = resolve(space.directory, config.egressTransforms[0].module)
  const { default: transform } = await import(pathToFileURL(modulePath).href)

  const result = await transform.transform({
    sessionId: 's', method: 'POST', headers: {}, protocol: 'responses', stage: 'initial',
    body: JSON.stringify(responsesBody()),
  })
  assert.ok(result, 'the registered transform must fold')
  assert.match(result.reason, /units/)
})

test('a settings change is written into the registered module', async () => {
  const space = workspace()
  const adapter = adapterFor(space)
  await adapter.run('configure', settingsOf({ overhead: 0.02 }))
  await adapter.run('configure', settingsOf({ overhead: 0.07, keepRecentUnits: 3, foldCompletedReplay: true }))

  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  const modulePath = resolve(space.directory, config.egressTransforms[0].module)
  const text = readFileSync(modulePath, 'utf8')
  const metadata = JSON.parse(text.slice('// TurnFold managed egress v2 '.length, text.indexOf('\n')))
  assert.equal(metadata.settings.keepRecentUnits, 3)
  assert.equal(metadata.settings.foldCompletedReplay, true)
  assert.ok(text.includes('"overhead":0.07'), 'the footer must carry the new settings')

  const { default: transform } = await import(pathToFileURL(modulePath).href)
  assert.equal(transform.id, 'turnfold')
})

test('a disabled registration ships a disabled transform', async () => {
  const space = workspace()
  await adapterFor(space).run('configure', settingsOf({ enabled: false }))
  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  assert.equal(config.egressTransforms[0].enabled, false)
  const modulePath = resolve(space.directory, config.egressTransforms[0].module)
  const { default: transform } = await import(pathToFileURL(modulePath).href)
  assert.equal(await transform.transform({
    sessionId: 's', method: 'POST', headers: {}, protocol: 'responses', stage: 'initial',
    body: JSON.stringify(responsesBody()),
  }), undefined, 'a disabled transform must be inert')
})

test('the generated module is byte-stable across identical configurations', async () => {
  const first = workspace()
  const second = workspace()
  await adapterFor(first).run('configure', settingsOf())
  await adapterFor(second).run('configure', settingsOf())

  const nameOf = space => readdirSync(join(space.directory, '.turnfold'))[0]
  assert.equal(nameOf(first), nameOf(second), 'identical settings must produce an identical module')
})

test('a real registered module archives replay only for an explicitly configured matching origin', async () => {
  const space = workspace()
  const configured = await adapterFor(space).run('configure', settingsOf({
    foldCompletedReplay: true,
    keepRecentUnits: 3,
    replayUpstreamOrigins: [' HTTPS://API.EXAMPLE.COM:443/ ', 'https://api.example.com'],
  }))
  assert.equal(configured.status, 200)
  assert.deepEqual(configured.body.replayUpstreamOrigins, ['https://api.example.com'])
  const transform = await registeredTransform(space)
  const context = { method: 'POST', stage: 'initial', protocol: 'responses', body: JSON.stringify(replayBody()) }
  for (const upstreamUrl of [
    undefined, 'https://other.example/v1/responses',
    'https://api.example.com.evil.example/v1/responses',
    'https://api.example.com@evil.example/v1/responses',
    'https://ignored:secret@api.example.com/v1/responses',
    'http://api.example.com/v1/responses',
    'https://api.example.com:8443/v1/responses',
  ]) {
    assert.equal(await transform.transform({ ...context, upstreamUrl }), undefined,
      String(upstreamUrl) + ' must preserve encrypted replay')
  }
  const result = await transform.transform({ ...context, upstreamUrl: 'https://api.example.com:443/v1/responses' })
  assert.ok(result, 'the configured origin must permit completed replay archival')
  assert.match(result.reason, /62->3 units/)
  const folded = JSON.parse(result.body)
  assert.equal(folded.input.filter(item => typeof item.encrypted_content === 'string').length, 3)
  assert.equal(result.body.includes('PRIVATE_REPLAY_0_'), false)
  assert.ok(result.body.includes('VISIBLE_SUMMARY_0'), 'visible original text must survive archival')
})

test('a real registered module with an empty origin list preserves replay even when archival is enabled', async () => {
  const space = workspace()
  const configured = await adapterFor(space).run('configure', settingsOf({ foldCompletedReplay: true }))
  assert.equal(configured.status, 200)
  const transform = await registeredTransform(space)
  const body = JSON.stringify(replayBody())
  for (const upstreamUrl of [undefined, 'https://api.example.com/v1/responses']) {
    assert.equal(await transform.transform({
      method: 'POST', stage: 'initial', protocol: 'responses', upstreamUrl, body,
    }), undefined, 'the default empty origin list must not grant replay archival')
  }
})
