import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRuntimeController } from '../runtime-control.js'
import { readSettings } from '../settings.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = join(ROOT, 'placement', 'egress-standalone.mjs')
const COMPANION = 'turnfold-legacy-coverage-recovery'
const settings = (overrides = {}) => readSettings({ enabled: true, foldAtUnits: 8, keepRecentUnits: 2, ...overrides })
const digest = value => createHash('sha256').update(value).digest('hex')

function fixture({ companion, extra = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'turnfold-runtime-'))
  const directory = join(root, 'billion-context')
  mkdirSync(directory, { recursive: true })
  const configPath = join(directory, 'billion-context.json')
  const gatePath = join(directory, '.turnfold-runtime.json')
  const other = { id: 'other', module: './other.mjs', enabled: true, priority: 20 }
  writeFileSync(join(directory, 'other.mjs'), 'export default { id: "other", transform: async () => undefined }\n')
  const entries = [other]
  let companionSourcePath
  if (typeof companion === 'boolean') {
    const source = 'export default Object.freeze({ id: "turnfold-legacy-coverage-recovery", async transform(ctx) { return { body: ctx.body, reason: "synthetic recovery fixture" } } })\n'
    const name = 'legacy-coverage-' + digest(source) + '.mjs'
    mkdirSync(join(directory, '.turnfold'))
    companionSourcePath = join(directory, '.turnfold', name)
    writeFileSync(companionSourcePath, source)
    entries.push({ id: COMPANION, module: './.turnfold/' + name, enabled: companion, priority: 990 })
  }
  writeFileSync(configPath, JSON.stringify({ providers: { untouched: { limit: 123 } }, ...extra, egressTransforms: entries }, null, 2))
  const config = () => JSON.parse(readFileSync(configPath, 'utf8'))
  const gate = () => JSON.parse(readFileSync(gatePath, 'utf8'))
  const imported = async id => {
    const entry = config().egressTransforms.find(candidate => candidate.id === id)
    assert.ok(entry, 'missing ' + id + ' registration')
    return (await import(pathToFileURL(resolve(directory, entry.module)).href)).default
  }
  const reloads = []
  let rejectReload = false
  const reload = async () => {
    reloads.push(config().egressTransforms.map(entry => ({ ...entry })))
    if (rejectReload) throw new Error('synthetic reload unavailable')
  }
  const controllers = []
  const controller = (options = {}) => {
    const instance = createRuntimeController({ configPath, sourcePath: SOURCE, authority: true, reload, ...options })
    controllers.push(instance)
    return instance
  }
  const cleanup = async () => { for (const instance of controllers.toReversed()) await instance.dispose() }
  return { root, directory, configPath, gatePath, companionSourcePath, other, config, gate, imported, reloads, controller, cleanup, failReload: value => { rejectReload = value } }
}

function request() {
  return {
    sessionId: 'synthetic-toggle-session', method: 'POST', headers: {}, protocol: 'responses', stage: 'initial',
    upstreamUrl: 'https://example.invalid/v1/responses',
    body: JSON.stringify({ model: 'synthetic-model', input: [
      { type: 'message', role: 'user', content: 'Synthetic task' },
      ...Array.from({ length: 24 }, (_, index) => [
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'synthetic answer ' + index + ' ' + 'x'.repeat(2000) }] },
        { type: 'function_call', call_id: 'synthetic-' + index, name: 'fixture', arguments: '{}' },
        { type: 'function_call_output', call_id: 'synthetic-' + index, output: 'synthetic result' },
      ]).flat(),
      { type: 'message', role: 'user', content: 'Latest synthetic instruction' },
    ] }),
  }
}

test('saved true → false → true synchronizes gate, entries and runtime reload', async t => {
  const space = fixture({ companion: true })
  t.after(space.cleanup)
  const control = space.controller()
  for (const enabled of [true, false, true]) {
    const result = await control.sync(settings({ enabled }))
    assert.equal(result.phase, 'synced', JSON.stringify(result))
    assert.equal(result.desiredEnabled, enabled)
    assert.equal(result.egressEnabled, enabled)
    assert.equal(space.gate().enabled, enabled)
    const entries = space.config().egressTransforms
    assert.equal(entries.find(entry => entry.id === 'turnfold').enabled, enabled)
    assert.equal(entries.find(entry => entry.id === COMPANION).enabled, enabled)
    assert.deepEqual(entries.find(entry => entry.id === 'other'), space.other)
    assert.deepEqual(space.config().providers, { untouched: { limit: 123 } })
    assert.ok(space.reloads.length > 0, 'sync must call the runtime reload')
    assert.deepEqual(space.reloads.at(-1), entries)
  }
})

test('OFF gates main and recovery objects that the proxy already imported', async t => {
  const space = fixture({ companion: true })
  t.after(space.cleanup)
  const control = space.controller()
  assert.equal((await control.sync(settings())).phase, 'synced')
  const main = await space.imported('turnfold')
  const recovery = await space.imported(COMPANION)
  const ctx = request()
  assert.ok(await main.transform(ctx), 'the fixture must exercise main folding')
  assert.ok(await recovery.transform(ctx), 'the fixture must exercise recovery')
  await control.sync(settings({ enabled: false }))
  assert.equal(await main.transform(ctx), undefined, 'an existing main closure must observe OFF')
  assert.equal(await recovery.transform(ctx), undefined, 'an existing recovery closure must observe OFF')
  await control.sync(settings())
  assert.ok(await main.transform(ctx), 'ON must restore an originally enabled main closure')
  assert.ok(await recovery.transform(ctx), 'ON must restore an originally enabled recovery closure')
})

test('dispose disables both exits, including already loaded modules', async t => {
  const space = fixture({ companion: true })
  t.after(space.cleanup)
  const control = space.controller()
  await control.sync(settings())
  const main = await space.imported('turnfold')
  const recovery = await space.imported(COMPANION)
  await control.dispose()
  assert.equal(space.gate().enabled, false)
  const entries = space.config().egressTransforms
  assert.equal(entries.find(entry => entry.id === 'turnfold').enabled, false)
  assert.equal(entries.find(entry => entry.id === COMPANION).enabled, false)
  assert.equal(await main.transform(request()), undefined)
  assert.equal(await recovery.transform(request()), undefined)
})

test('a diagnostic controller never changes the desktop gate or registrations', async t => {
  const space = fixture({ companion: true })
  t.after(space.cleanup)
  const desktop = space.controller()
  await desktop.sync(settings())
  const beforeConfig = readFileSync(space.configPath, 'utf8')
  const beforeGate = readFileSync(space.gatePath, 'utf8')
  const reloadCount = space.reloads.length
  const diagnostic = space.controller({ authority: false })
  assert.equal((await diagnostic.sync(settings({ enabled: false }))).phase, 'inactive')
  await diagnostic.dispose()
  assert.equal(readFileSync(space.configPath, 'utf8'), beforeConfig)
  assert.equal(readFileSync(space.gatePath, 'utf8'), beforeGate)
  assert.equal(space.reloads.length, reloadCount)
})

test('a diagnostic controller does not create a gate on an untouched configuration', async t => {
  const space = fixture()
  t.after(space.cleanup)
  const before = readFileSync(space.configPath, 'utf8')
  const diagnostic = space.controller({ authority: false })
  await diagnostic.sync(settings())
  await diagnostic.dispose()
  assert.equal(readFileSync(space.configPath, 'utf8'), before)
  assert.equal(existsSync(space.gatePath), false)
  assert.equal(space.reloads.length, 0)
})

test('old cleanup cannot close a new controller after ownership transfers', async t => {
  const space = fixture({ companion: true })
  t.after(space.cleanup)
  const old = space.controller({ ownerId: 'old-controller' })
  await old.sync(settings({ enabled: false }))
  const current = space.controller({ ownerId: 'new-controller' })
  await current.sync(settings())
  const before = readFileSync(space.gatePath, 'utf8')
  const config = readFileSync(space.configPath, 'utf8')
  const reloadCount = space.reloads.length
  await old.dispose()
  assert.equal(readFileSync(space.gatePath, 'utf8'), before)
  assert.equal(readFileSync(space.configPath, 'utf8'), config)
  assert.equal(space.reloads.length, reloadCount)
  assert.equal(space.gate().enabled, true)
})

test('an old controller cannot reclaim ownership during delayed sync', async t => {
  const space = fixture()
  t.after(space.cleanup)
  const old = space.controller({ ownerId: 'old-sync-controller' })
  await old.sync(settings())
  const current = space.controller({ ownerId: 'new-sync-controller' })
  await current.sync(settings())
  const before = readFileSync(space.gatePath, 'utf8')
  await old.sync(settings({ enabled: false }))
  assert.equal(readFileSync(space.gatePath, 'utf8'), before)
  assert.equal(space.gate().enabled, true)
})

test('reload failure leaves OFF effective and reports an error', async t => {
  const space = fixture({ companion: true })
  t.after(space.cleanup)
  const control = space.controller()
  await control.sync(settings())
  const main = await space.imported('turnfold')
  const recovery = await space.imported(COMPANION)
  space.failReload(true)
  const result = await control.sync(settings({ enabled: false }))
  assert.equal(result.phase, 'error', JSON.stringify(result))
  assert.ok(result.code, 'reload failure must be visible in status')
  assert.equal(space.gate().enabled, false, 'gate OFF must precede runtime reload')
  assert.equal(await main.transform(request()), undefined)
  assert.equal(await recovery.transform(request()), undefined)
  assert.notEqual(control.snapshot().phase, 'synced')
})

test('failed reload retries when persisted settings are already identical', async t => {
  const space = fixture({ companion: true })
  t.after(space.cleanup)
  const control = space.controller()
  await control.sync(settings())
  space.failReload(true)
  assert.equal((await control.sync(settings({ enabled: false }))).phase, 'error')
  const persisted = readFileSync(space.configPath, 'utf8')
  const before = space.reloads.length
  space.failReload(false)
  const retried = await control.sync(settings({ enabled: false }))
  assert.equal(retried.phase, 'synced', JSON.stringify(retried))
  assert.ok(space.reloads.length > before, 'no-op disk configure must not suppress a pending reload')
  assert.equal(readFileSync(space.configPath, 'utf8'), persisted)
  assert.equal(space.gate().enabled, false)
})

test('a previously disabled companion remains disabled across OFF and ON', async t => {
  const space = fixture({ companion: false, extra: { untouchedFlag: 'preserve me' } })
  t.after(space.cleanup)
  const control = space.controller()
  const original = readFileSync(space.companionSourcePath, 'utf8')
  for (const enabled of [true, false, true]) {
    const result = await control.sync(settings({ enabled }))
    assert.equal(result.phase, 'synced', JSON.stringify(result))
    assert.equal(space.config().egressTransforms.find(entry => entry.id === COMPANION).enabled, false)
    assert.equal(space.config().untouchedFlag, 'preserve me')
    assert.deepEqual(space.config().egressTransforms.find(entry => entry.id === 'other'), space.other)
    assert.equal(readFileSync(space.companionSourcePath, 'utf8'), original, 'recovery source/data remain immutable')
  }
})

test('placement off closes external folding while stream preserves the existing bili override', async t => {
  for (const placement of ['stream', 'off']) await t.test(placement, async t => {
    const space = fixture({ companion: true })
    t.after(space.cleanup)
    const control = space.controller()
    await control.sync(settings())
    const main = await space.imported('turnfold')
    const recovery = await space.imported(COMPANION)
    await control.sync(settings({ placement }))
    const enabled = placement === 'stream'
    assert.equal(space.gate().enabled, enabled)
    assert.equal(space.config().egressTransforms.find(entry => entry.id === 'turnfold').enabled, enabled)
    if (enabled) {
      assert.ok(await main.transform(request()))
      assert.ok(await recovery.transform(request()))
    } else {
      assert.equal(await main.transform(request()), undefined)
      assert.equal(await recovery.transform(request()), undefined)
    }
  })
})

test('failed reload while enabling never opens the existing module gate', async t => {
  const space = fixture({ companion: true })
  t.after(space.cleanup)
  const control = space.controller()
  await control.sync(settings())
  const main = await space.imported('turnfold')
  const recovery = await space.imported(COMPANION)
  await control.sync(settings({ enabled: false }))
  space.failReload(true)
  const failed = await control.sync(settings())
  assert.equal(failed.phase, 'error')
  assert.equal(space.gate().enabled, false)
  assert.equal(await main.transform(request()), undefined)
  assert.equal(await recovery.transform(request()), undefined)
  space.failReload(false)
  assert.equal((await control.sync(settings())).phase, 'synced')
  assert.ok(await main.transform(request()))
  assert.ok(await recovery.transform(request()))
})

test('expired or invalid leases close both already imported exits', async t => {
  const space = fixture({ companion: true })
  t.after(space.cleanup)
  const control = space.controller()
  await control.sync(settings())
  const main = await space.imported('turnfold')
  const recovery = await space.imported(COMPANION)
  const valid = space.gate()
  for (const leaseExpiresAt of [0, Date.now() - 1, undefined, null, 'invalid']) {
    writeFileSync(space.gatePath, JSON.stringify({ ...valid, leaseExpiresAt }))
    assert.equal(await main.transform(request()), undefined, 'main accepted invalid lease: ' + leaseExpiresAt)
    assert.equal(await recovery.transform(request()), undefined, 'recovery accepted invalid lease: ' + leaseExpiresAt)
  }
})

test('a new owner preserves companion restore intent saved by an OFF predecessor', async t => {
  const space = fixture({ companion: true })
  t.after(space.cleanup)
  const old = space.controller()
  await old.sync(settings())
  await old.dispose()
  assert.equal(space.config().egressTransforms.find(entry => entry.id === COMPANION).enabled, false)
  const current = space.controller()
  await current.sync(settings())
  assert.equal(space.config().egressTransforms.find(entry => entry.id === COMPANION).enabled, true)
  const recovery = await space.imported(COMPANION)
  assert.ok(await recovery.transform(request()))
})

test('concurrent controllers serialize edits and preserve other entries', async t => {
  const space = fixture({ companion: true, extra: { untouchedNested: { value: [1, 2, 3] } } })
  t.after(space.cleanup)
  const first = space.controller({ ownerId: 'concurrent-first' })
  const second = space.controller({ ownerId: 'concurrent-second' })
  await Promise.all([first.sync(settings()), second.sync(settings({ enabled: false }))])
  await second.sync(settings({ enabled: false }))
  const config = space.config()
  assert.equal(config.egressTransforms.filter(entry => entry.id === 'turnfold').length, 1)
  assert.equal(config.egressTransforms.filter(entry => entry.id === COMPANION).length, 1)
  assert.deepEqual(config.egressTransforms.find(entry => entry.id === 'other'), space.other)
  assert.deepEqual(config.untouchedNested, { value: [1, 2, 3] })
  assert.equal(space.gate().enabled, false)
})
