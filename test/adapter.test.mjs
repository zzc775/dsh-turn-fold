import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

import { createBillionContextAdapter, locateConfig, ID } from '../adapters/billion-context.js'

const EGRESS_SOURCE = 'export function createEgressTransform(options = {}) {\n  return { id: "turnfold", transform: async () => undefined }\n}\n\nexport default createEgressTransform()\n'

/** A temp workspace with a bili config and a fake egress source. */
function workspace(configText) {
  const root = mkdtempSync(join(tmpdir(), 'turnfold-'))
  // locateConfig appends `billion-context/` under XDG_CONFIG_HOME.
  const directory = join(root, 'billion-context')
  mkdirSync(directory, { recursive: true })
  const configPath = join(directory, 'billion-context.json')
  if (configText !== undefined) writeFileSync(configPath, configText, 'utf8')
  const sourcePath = join(root, 'egress-source.mjs')
  writeFileSync(sourcePath, EGRESS_SOURCE, 'utf8')
  return { root, directory, configPath, sourcePath }
}

const settingsOf = (over = {}) => ({
  enabled: true, foldAtUnits: 60, keepRecentUnits: 12, foldCompletedReplay: false, replayUpstreamOrigins: [], overhead: 0.02, ...over,
})

const sourceHash = text => createHash('sha256').update(text).digest('hex')

/** A byte-for-byte fixture of the managed module format shipped by 2.5.x. */
function installLegacy(space, settings, {
  source = EGRESS_SOURCE, metadataHash = sourceHash(source), contentTransform = value => value,
} = {}) {
  const metadata = { settings, sourceSha256: metadataHash }
  const originalEnding = 'export default createEgressTransform()\n'
  const content = contentTransform(`// TurnFold managed egress v2 ${JSON.stringify(metadata)}\n`
    + source.slice(0, -originalEnding.length)
    + `export default createEgressTransform(${JSON.stringify(settings)})\n`)
  const name = `turnfold-${sourceHash(content)}.mjs`
  const directory = join(space.directory, '.turnfold')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, name), content, 'utf8')
  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  config.egressTransforms = [{ id: ID, module: `./.turnfold/${name}`, enabled: settings.enabled, priority: 1000 }]
  writeFileSync(space.configPath, JSON.stringify(config, null, 2), 'utf8')
  return { name, content, path: join(directory, name) }
}

function registeredModule(space) {
  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  const entry = config.egressTransforms.find(entry => entry.id === ID)
  const text = readFileSync(join(space.directory, entry.module), 'utf8')
  const metadata = JSON.parse(text.slice('// TurnFold managed egress v2 '.length, text.indexOf('\n')))
  return { config, entry, text, metadata }
}

const adapterFor = space => createBillionContextAdapter({
  env: { XDG_CONFIG_HOME: space.root },
  home: space.root,
  cwd: space.root,
  sourcePath: space.sourcePath,
})

// ── path resolution ───────────────────────────────────────────────────────

test('the default path follows XDG_CONFIG_HOME', async () => {
  const space = workspace('{}')
  const location = await locateConfig({ env: { XDG_CONFIG_HOME: space.root }, home: space.root, cwd: space.root })
  assert.equal(location.configPath, join(space.root, 'billion-context', 'billion-context.json'))
  assert.equal(location.configSource, 'default')
})

test('an absolute BILI_CONFIG_FILE wins', async () => {
  const space = workspace('{}')
  const location = await locateConfig({
    env: { BILI_CONFIG_FILE: space.configPath }, home: space.root, cwd: space.root,
  })
  assert.equal(location.configPath, space.configPath)
  assert.equal(location.configSource, 'environment')
})

// ── status ────────────────────────────────────────────────────────────────

test('an unregistered config reports unconfigured', async () => {
  const space = workspace('{}')
  const result = await adapterFor(space).run('status', settingsOf())
  assert.equal(result.body.state, 'unconfigured')
  assert.equal(result.body.registered, false)
  assert.equal(result.body.canConfigure, true)
})

test('a missing config reports unavailable, not an error', async () => {
  const space = workspace(undefined)
  const result = await adapterFor(space).run('status', settingsOf())
  assert.equal(result.body.state, 'unavailable')
  assert.equal(result.body.code, 'config-not-found')
})

test('an invalid config reports an error', async () => {
  const space = workspace('{not json')
  const result = await adapterFor(space).run('status', settingsOf())
  assert.equal(result.body.state, 'error')
  assert.equal(result.body.code, 'invalid-config')
})

test('an unrelated egress entry is left alone', async () => {
  const space = workspace(JSON.stringify({ egressTransforms: [{ id: 'other', module: './x.mjs' }] }, null, 2))
  const result = await adapterFor(space).run('status', settingsOf())
  assert.equal(result.body.registered, false)
})

// ── configure ─────────────────────────────────────────────────────────────

test('configure writes an entry and a self-verifying module', async () => {
  const space = workspace(JSON.stringify({ providers: {} }, null, 2))
  const result = await adapterFor(space).run('configure', settingsOf())
  assert.equal(result.status, 200)
  assert.equal(result.body.registered, true)
  assert.equal(result.body.moduleVerified, true)

  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  assert.equal(config.egressTransforms.length, 1)
  assert.equal(config.egressTransforms[0].id, ID)
  assert.equal(config.egressTransforms[0].priority, 1000)
  assert.equal(config.egressTransforms[0].enabled, true)
  assert.ok(config.egressTransforms[0].module.startsWith('./.turnfold/turnfold-'))

  const modules = readdirSync(join(space.directory, '.turnfold'))
  assert.equal(modules.length, 1)
  const generated = readFileSync(join(space.directory, '.turnfold', modules[0]), 'utf8')
  assert.deepEqual(registeredModule(space).metadata.settings, settingsOf())
  assert.ok(generated.includes('createEgressTransform('))
})

test('configure preserves every unrelated byte of the config', async () => {
  const original = '{\n  "providers": {"a": {"b": 1}},\n  "dsh": {"contextTabLabel": "压缩账本"}\n}\n'
  const space = workspace(original)
  await adapterFor(space).run('configure', settingsOf())
  const text = readFileSync(space.configPath, 'utf8')
  assert.ok(text.includes('"providers": {"a": {"b": 1}}'), 'providers must survive verbatim')
  assert.ok(text.includes('"contextTabLabel": "压缩账本"'), 'unicode must survive verbatim')
})

test('configure replaces an existing turnfold entry rather than duplicating it', async () => {
  const space = workspace('{}')
  const adapter = adapterFor(space)
  await adapter.run('configure', settingsOf())
  await adapter.run('configure', settingsOf({ overhead: 0.05 }))
  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  assert.equal(config.egressTransforms.filter(entry => entry.id === ID).length, 1)
})

test('configure reports a conflict when the module was tampered with', async () => {
  const space = workspace('{}')
  const adapter = adapterFor(space)
  await adapter.run('configure', settingsOf())
  const directory = join(space.directory, '.turnfold')
  const [name] = readdirSync(directory)
  writeFileSync(join(directory, name), 'tampered', 'utf8')
  const result = await adapter.run('status', settingsOf())
  assert.equal(result.body.state, 'conflict')
})

test('configure rejects a foreign entry that claims our id', async () => {
  const config = JSON.stringify({
    egressTransforms: [{ id: ID, module: './elsewhere.mjs', enabled: true, priority: 1000 }],
  }, null, 2)
  const space = workspace(config)
  const result = await adapterFor(space).run('configure', settingsOf())
  assert.equal(result.status, 409)
})

test('a generated module in a regular managed directory verifies successfully', async () => {
  const space = workspace('{}')
  const adapter = adapterFor(space)
  await adapter.run('configure', settingsOf())
  const result = await adapter.run('status', settingsOf())
  assert.equal(result.body.moduleVerified, true)
})

test('a disabled setting is persisted as enabled:false', async () => {
  const space = workspace('{}')
  await adapterFor(space).run('configure', settingsOf({ enabled: false }))
  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  assert.equal(config.egressTransforms[0].enabled, false)
})

test('settings drift is reported rather than hidden', async () => {
  const space = workspace('{}')
  const adapter = adapterFor(space)
  await adapter.run('configure', settingsOf())
  const result = await adapter.run('status', settingsOf({ foldAtUnits: 20, overhead: 0.5 }))
  assert.equal(result.body.code, 'settings-changed')
})

test('verified legacy two, three and five-field modules migrate to the complete settings shape', async t => {
  for (const saved of [
    { enabled: true, overhead: 0.02 },
    { enabled: true, foldAtUnits: 60, overhead: 0.02 },
    { enabled: true, foldAtUnits: 60, keepRecentUnits: 12, foldCompletedReplay: false, overhead: 0.02 },
  ]) await t.test(`${Object.keys(saved).length}-field legacy settings`, async () => {
    const space = workspace(JSON.stringify({ providers: { untouched: 'yes' } }))
    const legacy = installLegacy(space, saved)
    const adapter = adapterFor(space)
    const before = await adapter.run('status', settingsOf())
    assert.equal(before.body.moduleVerified, true)
    assert.equal(before.body.code, 'settings-changed')
    const result = await adapter.run('configure', settingsOf())
    assert.equal(result.status, 200)
    assert.equal(result.body.moduleVerified, true)
    const current = registeredModule(space)
    assert.deepEqual(current.metadata.settings, settingsOf())
    assert.deepEqual(current.config.providers, { untouched: 'yes' })
    assert.equal(current.config.egressTransforms.length, 1)
    assert.notEqual(current.entry.module, `./.turnfold/${legacy.name}`)
    assert.equal(readFileSync(legacy.path, 'utf8'), legacy.content, 'the verified old module stays intact')
    assert.equal((await adapter.run('status', settingsOf())).body.code, null)
  })
})

test('source changes rewrite a verified module even when settings are identical', async () => {
  const space = workspace('{}')
  const adapter = adapterFor(space)
  await adapter.run('configure', settingsOf())
  const previous = registeredModule(space)
  writeFileSync(space.sourcePath, `// next release source\n${EGRESS_SOURCE}`, 'utf8')
  const before = await adapter.run('status', settingsOf())
  assert.equal(before.body.code, 'source-changed')
  assert.equal(before.body.moduleVerified, true)
  const configured = await adapter.run('configure', settingsOf())
  assert.equal(configured.status, 200)
  const current = registeredModule(space)
  assert.notEqual(current.entry.module, previous.entry.module)
  assert.match(current.text, /next release source/)
  assert.deepEqual(current.metadata.settings, previous.metadata.settings)
  assert.equal((await adapter.run('status', settingsOf())).body.code, null)
})

test('recent-turn and replay settings drift is captured in a new module', async () => {
  const space = workspace('{}')
  const adapter = adapterFor(space)
  await adapter.run('configure', settingsOf())
  const changed = settingsOf({ keepRecentUnits: 3, foldCompletedReplay: true })
  assert.equal((await adapter.run('status', changed)).body.code, 'settings-changed')
  assert.equal((await adapter.run('configure', changed)).status, 200)
  assert.deepEqual(registeredModule(space).metadata.settings, changed)
})

test('configured replay origins are canonicalized in metadata and reported status', async () => {
  const space = workspace('{}')
  const adapter = adapterFor(space)
  const settings = settingsOf({
    replayUpstreamOrigins: [
      ' HTTPS://API.EXAMPLE.COM:443/ ', 'https://api.example.com',
      'https://api.example.com/v1', 'http://127.0.0.1:23456/',
    ],
  })
  const expected = ['https://api.example.com', 'http://127.0.0.1:23456']
  const configured = await adapter.run('configure', settings)
  assert.equal(configured.status, 200)
  assert.deepEqual(configured.body.replayUpstreamOrigins, expected)
  assert.deepEqual(registeredModule(space).metadata.settings.replayUpstreamOrigins, expected)
  const status = await adapter.run('status', settings)
  assert.equal(status.body.code, null, 'equivalent input must not report settings drift')
  assert.deepEqual(status.body.replayUpstreamOrigins, expected)
})

test('adding, changing and removing replay origins updates module identity and drift status', async () => {
  const space = workspace('{}')
  const adapter = adapterFor(space)
  await adapter.run('configure', settingsOf())
  let previous = registeredModule(space).entry.module
  for (const replayUpstreamOrigins of [
    ['https://first.example'], ['https://second.example:8443'], [],
  ]) {
    const settings = settingsOf({ replayUpstreamOrigins })
    assert.equal((await adapter.run('status', settings)).body.code, 'settings-changed')
    assert.equal((await adapter.run('configure', settings)).status, 200)
    const current = registeredModule(space)
    assert.notEqual(current.entry.module, previous)
    assert.deepEqual(current.metadata.settings.replayUpstreamOrigins, replayUpstreamOrigins)
    assert.equal((await adapter.run('status', settings)).body.code, null)
    previous = current.entry.module
  }
})

test('a legacy module with a forged source hash cannot be migrated or overwritten', async () => {
  const space = workspace('{}')
  const legacy = installLegacy(space, { enabled: true, overhead: 0.02 }, { metadataHash: '0'.repeat(64) })
  const originalConfig = readFileSync(space.configPath, 'utf8')
  const result = await adapterFor(space).run('configure', settingsOf())
  assert.equal(result.status, 409)
  assert.equal(result.body.code, 'module-conflict')
  assert.equal(readFileSync(space.configPath, 'utf8'), originalConfig)
  assert.equal(readFileSync(legacy.path, 'utf8'), legacy.content)
  assert.equal(readdirSync(join(space.directory, '.turnfold')).length, 1)
})

test('unknown legacy setting shapes are conflicts even with self-consistent hashes', async () => {
  const space = workspace('{}')
  installLegacy(space, { enabled: true, overhead: 0.02, unknown: true })
  const originalConfig = readFileSync(space.configPath, 'utf8')
  const result = await adapterFor(space).run('configure', settingsOf())
  assert.equal(result.status, 409)
  assert.equal(result.body.code, 'module-conflict')
  assert.equal(readFileSync(space.configPath, 'utf8'), originalConfig)
})

test('legacy header and footer must verify even when the filename matches the content', async t => {
  for (const [label, contentTransform] of [
    ['header', text => text.replace('managed egress v2', 'unmanaged egress v2')],
    ['footer', text => text.replace(/export default createEgressTransform\([^\n]*\)\n$/, 'export default createEgressTransform()\n')],
  ]) await t.test(label, async () => {
    const space = workspace('{}')
    installLegacy(space, { enabled: true, overhead: 0.02 }, { contentTransform })
    const originalConfig = readFileSync(space.configPath, 'utf8')
    const result = await adapterFor(space).run('configure', settingsOf())
    assert.equal(result.status, 409)
    assert.equal(result.body.code, 'module-conflict')
    assert.equal(readFileSync(space.configPath, 'utf8'), originalConfig)
    assert.equal(readdirSync(join(space.directory, '.turnfold')).length, 1)
  })
})

// ── remove ────────────────────────────────────────────────────────────────

test('remove drops our entry and keeps the rest of the file', async () => {
  const space = workspace(JSON.stringify({ providers: { a: 1 } }, null, 2))
  const adapter = adapterFor(space)
  await adapter.run('configure', settingsOf())
  const result = await adapter.run('remove', settingsOf())
  assert.equal(result.status, 200)
  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  assert.deepEqual(config.egressTransforms, [])
  assert.deepEqual(config.providers, { a: 1 })
})

test('remove on an unconfigured file is a no-op', async () => {
  const space = workspace('{}')
  const before = readFileSync(space.configPath, 'utf8')
  const result = await adapterFor(space).run('remove', settingsOf())
  assert.equal(result.status, 200)
  assert.equal(readFileSync(space.configPath, 'utf8'), before)
})

test('remove keeps generated modules on disk', async () => {
  const space = workspace('{}')
  const adapter = adapterFor(space)
  await adapter.run('configure', settingsOf())
  const directory = join(space.directory, '.turnfold')
  const [name] = readdirSync(directory)
  await adapter.run('remove', settingsOf())
  assert.ok(existsSync(join(directory, name)))
})

// ── contract ──────────────────────────────────────────────────────────────

test('an unknown action is rejected', async () => {
  const space = workspace('{}')
  const result = await adapterFor(space).run('nope', settingsOf())
  assert.equal(result.status, 400)
})

test('operations are serialized', async () => {
  const space = workspace('{}')
  const adapter = adapterFor(space)
  await Promise.all([
    adapter.run('configure', settingsOf()),
    adapter.run('status', settingsOf()),
    adapter.run('configure', settingsOf()),
  ])
  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  assert.equal(config.egressTransforms.filter(entry => entry.id === ID).length, 1)
})
