import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRuntimeController, profileOwnsRuntime } from '../runtime-control.js'
import { readSettings } from '../settings.js'

test('only the installed native desktop host may own the desktop switch', () => {
  const home = path.resolve(tmpdir(), 'synthetic-dsh-home')
  const dir = path.join(home, 'profiles', 'desktop')
  const profile = { name: 'desktop', home, dir, startedBundles: ['dsh-turn-fold'] }
  const ctx = { get: () => profile }
  const source = pathToFileURL(path.join(dir, 'node_modules', 'dsh-turn-fold', 'runtime-control.js')).href
  const host = path.resolve(home, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js')
  assert.equal(profileOwnsRuntime(ctx, source, ['electron', host, dir]), true)
  assert.equal(profileOwnsRuntime(ctx, source, ['node', 'dsh.mjs', '--profile', 'desktop']), false)
  assert.equal(profileOwnsRuntime(ctx, source, ['electron', 'diagnostic.mjs', dir]), false)
  assert.equal(profileOwnsRuntime(ctx, source, ['electron', host, path.join(home, 'other')]), false)
  assert.equal(profileOwnsRuntime(ctx, import.meta.url, ['electron', host, dir]), false)
  assert.equal(profileOwnsRuntime({ get: () => ({ ...profile, startedBundles: [] }) }, source, ['electron', host, dir]), false)
  assert.equal(profileOwnsRuntime({}, source, ['electron', host, dir]), false)
})

test('HTTP success without an explicit reload acknowledgement keeps the gate OFF', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'turnfold-reload-ack-'))
  const configPath = path.join(directory, 'billion-context.json')
  writeFileSync(configPath, '{}')
  const previous = globalThis.fetch
  let acknowledged = false
  globalThis.fetch = async () => ({ ok: true, json: async () => acknowledged ? { ok: true } : {} })
  const control = createRuntimeController({ authority: true, configPath })
  try {
    const settings = readSettings({ enabled: false })
    assert.equal((await control.sync(settings)).phase, 'error')
    assert.equal(JSON.parse(readFileSync(path.join(directory, '.turnfold-runtime.json'))).enabled, false)
    acknowledged = true
    assert.equal((await control.sync(settings)).phase, 'synced')
  } finally {
    await control.dispose()
    globalThis.fetch = previous
  }
})
