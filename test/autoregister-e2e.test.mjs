import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { ensureRegistered, AUTO_REASONS } from '../autoregister.js'
import { createBillionContextAdapter } from '../adapters/billion-context.js'
import { readSettings } from '../settings.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BUNDLE = resolve(ROOT, 'placement/egress-standalone.mjs')

/** A temp bili workspace wired to the REAL generated transform. */
function workspace(initial = '{\n  "providers": {},\n  "egressTransforms": []\n}\n') {
  const root = mkdtempSync(join(tmpdir(), 'turnfold-auto-'))
  const directory = join(root, 'billion-context')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'billion-context.json'), initial, 'utf8')
  const adapter = createBillionContextAdapter({
    env: { XDG_CONFIG_HOME: root },
    home: root,
    cwd: root,
    sourcePath: BUNDLE,
  })
  return { root, directory, configPath: join(directory, 'billion-context.json'), adapter }
}

const biliLive = { internal: false, bili: true, biliRuntime: true, biliRegistered: false }

test('a fresh install registers itself when bili is live', async () => {
  const space = workspace()
  const outcome = await ensureRegistered(readSettings({ autoRegister: true }), biliLive, { adapter: space.adapter })
  assert.equal(outcome.registered, true, `registration failed: ${JSON.stringify(outcome)}`)
  assert.equal(outcome.reason, AUTO_REASONS.REGISTERED)

  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  assert.equal(config.egressTransforms.length, 1)
  assert.equal(config.egressTransforms[0].id, 'turnfold')
})

test('the registered module imports and folds, the way bili loads it', async () => {
  const space = workspace()
  await ensureRegistered(readSettings({ autoRegister: true, foldAtUnits: 30 }), biliLive, { adapter: space.adapter })

  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  const modulePath = resolve(space.directory, config.egressTransforms[0].module)
  const { default: transform } = await import(pathToFileURL(modulePath).href)
  assert.equal(transform.id, 'turnfold')

  const body = {
    model: 'm',
    input: [
      { type: 'message', role: 'user', content: 'task' },
      // bili may already have reduced a long history below 60 turns; the
      // configured egress threshold must still be carried into its module.
      ...Array.from({ length: 50 }, (_, i) => ([
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `a${i} ${'x'.repeat(4000)}` }] },
        { type: 'function_call', call_id: `c${i}`, name: 'f', arguments: '{}' },
        { type: 'function_call_output', call_id: `c${i}`, output: 'ok' },
      ])).flat(),
      { type: 'message', role: 'user', content: 'latest' },
    ],
  }
  const folded = await transform.transform({
    sessionId: 's', method: 'POST', headers: {}, protocol: 'responses', stage: 'initial',
    body: JSON.stringify(body),
  })
  assert.ok(folded, 'the registered transform must fold')
})

test('a second boot leaves the identical entry untouched', async () => {
  const space = workspace()
  const settings = readSettings({ autoRegister: true })
  await ensureRegistered(settings, biliLive, { adapter: space.adapter })
  const first = readFileSync(space.configPath, 'utf8')

  const second = await ensureRegistered(settings, biliLive, { adapter: space.adapter })
  assert.equal(second.registered, true)
  assert.equal(second.reason, AUTO_REASONS.PRESENT, 'an exact match must be reported as present')
  assert.equal(readFileSync(space.configPath, 'utf8'), first, 'the file must not be rewritten')
})

test('a new egress source is automatically installed when captured settings are unchanged', async () => {
  const space = workspace()
  const sourcePath = join(space.root, 'current-egress.mjs')
  const source = readFileSync(BUNDLE, 'utf8')
  writeFileSync(sourcePath, source, 'utf8')
  const adapter = createBillionContextAdapter({
    env: { XDG_CONFIG_HOME: space.root }, home: space.root, cwd: space.root, sourcePath,
  })
  const settings = readSettings({ autoRegister: true })
  await ensureRegistered(settings, biliLive, { adapter })
  const first = JSON.parse(readFileSync(space.configPath, 'utf8')).egressTransforms[0]
  writeFileSync(sourcePath, `// updated egress implementation\n${source}`, 'utf8')
  const outcome = await ensureRegistered(settings, biliLive, { adapter })
  assert.equal(outcome.registered, true)
  assert.equal(outcome.reason, AUTO_REASONS.REGISTERED)
  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  assert.equal(config.egressTransforms.length, 1)
  assert.notEqual(config.egressTransforms[0].module, first.module)
  const generatedPath = resolve(space.directory, config.egressTransforms[0].module)
  const generated = readFileSync(generatedPath, 'utf8')
  assert.match(generated, /updated egress implementation/)
  const { default: transform } = await import(pathToFileURL(generatedPath).href)
  assert.equal(transform.id, 'turnfold')
  assert.equal((await ensureRegistered(settings, biliLive, { adapter })).reason, AUTO_REASONS.PRESENT)
})

test('an unrelated egress entry survives registration', async () => {
  const initial = JSON.stringify({
    egressTransforms: [{ id: 'other', module: './other.mjs', enabled: true, priority: 10 }],
  }, null, 2)
  const space = workspace(initial)
  await ensureRegistered(readSettings({ autoRegister: true }), biliLive, { adapter: space.adapter })

  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  assert.equal(config.egressTransforms.length, 2)
  assert.ok(config.egressTransforms.some(entry => entry.id === 'other'))
})

test('no config is created where none exists', async () => {
  const root = mkdtempSync(join(tmpdir(), 'turnfold-none-'))
  const adapter = createBillionContextAdapter({
    env: { XDG_CONFIG_HOME: root }, home: root, cwd: root, sourcePath: BUNDLE,
  })
  const outcome = await ensureRegistered(readSettings({ autoRegister: true }), biliLive, { adapter })
  assert.equal(outcome.registered, false)
  assert.equal(existsSync(join(root, 'billion-context', 'billion-context.json')), false)
})

test('an already folded module is not duplicated on repeated boots', async () => {
  const space = workspace()
  const settings = readSettings({ autoRegister: true })
  for (let i = 0; i < 3; i++) await ensureRegistered(settings, biliLive, { adapter: space.adapter })
  const config = JSON.parse(readFileSync(space.configPath, 'utf8'))
  assert.equal(config.egressTransforms.length, 1)
  assert.equal(readdirSync(join(space.directory, '.turnfold')).length, 1, 'one module, not one per boot')
})
