import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
const ROOT = resolve(dirname(SELF), '..')
// Running an installed desktop application is an explicit local integration
// opt-in. Ordinary unit tests and CI never discover or launch a user's DSH.
const EXECUTABLE = process.env.TURNFOLD_DSH_EXECUTABLE?.trim()

async function actualLoaderScenario() {
  const host = join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai')
  const { Context } = await import(pathToFileURL(join(host, 'cordis', 'lib', 'index.js')).href)
  const { Loader, Group } = await import(pathToFileURL(join(host, 'cordis-plugin-loader', 'lib', 'index.js')).href)
  const turnfold = await import(pathToFileURL(join(ROOT, 'index.js')).href)
  const directory = mkdtempSync(join(tmpdir(), 'turnfold-loader-profile-'))
  const configPath = join(directory, 'billion-context.json')
  const gatePath = join(directory, '.turnfold-runtime.json')
  writeFileSync(configPath, JSON.stringify({ providers: {}, egressTransforms: [] }))
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ type: 'module', private: true }))
  const gate = () => existsSync(gatePath) ? JSON.parse(readFileSync(gatePath, 'utf8')) : null
  const config = enabled => ({ enabled, autoRegister: true, foldAtUnits: 8, keepRecentUnits: 2 })
  const ctx = new Context()
  ctx.reflect.provide('llm', { listProviders: () => [], stream: () => { throw new Error('no model request is allowed') } })
  const routes = new Map()
  ctx.reflect.provide('connection', { fetch: { register(route) {
    routes.set(route.path, route)
    return () => { if (routes.get(route.path) === route) routes.delete(route.path) }
  } } })
  const changes = []
  let starts = 0, reloads = 0
  globalThis.__BILI_DSH_COMPACTION_VERDICT__ = 'active'
  const wrapped = {
    Config: turnfold.Config, inject: turnfold.inject,
    apply(scope, settings) {
      starts++
      scope.on('loader/volatile-update', paths => { changes.push(paths) })
      return turnfold.apply(scope, settings, { runtime: {
        configPath, sourcePath: join(ROOT, 'placement', 'egress-standalone.mjs'), authority: true,
        reload: async () => { reloads++ },
      } })
    },
  }
  const loader = new Loader(ctx, { baseUrl: pathToFileURL(directory + '/').href })
  loader.commit = () => {}
  loader.builtins.turnfold = wrapped
  loader.builtins.group = Group
  const until = async (predicate, description) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (await predicate()) return
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    const route = routes.get('/api/dsh-turn-fold/status')
    const status = route ? await (await route.fetch()).json() : null
    assert.fail(description + ': ' + JSON.stringify({ gate: gate(), status, starts, rootState: ctx.fiber.state, logs: ctx.logger.buffer.map(log => ({ ...log, args: log.args.map(value => value?.stack ?? value) })), entries: [...loader.entries()].map(entry => ({ id: entry.options.id, state: entry.fiber?.state, error: String(entry.fiber?._error) })) }))
  }
  try {
    // Loader installs its isolation hooks as a child plugin. Let that real
    // lifecycle settle before creating the first entry, as host boot does.
    for (const runtime of ctx.registry.values()) for (const fiber of runtime.fibers) await fiber.await()
    await loader.root.update([{ id: 'turn-fold', name: 'cordis:turnfold', config: config(true) }])
    await loader.await()
    const entry = loader.resolve('turn-fold')
    await until(() => gate()?.enabled === true, 'startup failed to enable egress')
    assert.equal(starts, 1)
    const firstFiber = entry.fiber
    const beforeReloads = reloads
    await entry.update({ config: config(false) })
    await until(() => gate()?.enabled === false, 'volatile OFF did not close gate')
    const offRoute = routes.get('/api/dsh-turn-fold/status')
    const off = await (await offRoute.fetch()).json()
    assert.equal(off.settings.enabled, false)
    assert.equal(off.runtimeControl.phase, 'synced')
    assert.equal(off.runtimeControl.egressEnabled, false)
    assert.ok(reloads > beforeReloads, 'volatile OFF must reload without a model request')
    assert.strictEqual(entry.fiber, firstFiber, 'volatile save must update the running fiber')
    assert.equal(starts, 1, 'volatile save unexpectedly restarted the plugin')
    assert.ok(changes.some(paths => paths.some(path => path.join('.') === 'enabled')))
    await entry.update({ config: config(true) })
    await until(() => gate()?.enabled === true, 'volatile ON did not reopen gate')
    assert.strictEqual(entry.fiber, firstFiber)
    assert.equal(starts, 1)

    await entry.update({ disabled: true })
    assert.equal(gate()?.enabled, false, 'plugin manager disable must await external OFF')
    assert.equal(JSON.parse(readFileSync(configPath, 'utf8')).egressTransforms.find(item => item.id === 'turnfold').enabled, false)
    await entry.update({ disabled: false })
    await loader.await()
    await until(() => gate()?.enabled === true, 'reenabling the plugin did not reopen gate')
    assert.equal(starts, 2)
    await entry.update({ disabled: true })

    await loader.root.update([
      { id: 'turn-fold', name: 'cordis:turnfold', disabled: true, config: config(true) },
      { id: 'synthetic-bundle', name: 'cordis:group', config: [
        { id: 'bundled-turn-fold', name: 'cordis:turnfold', config: config(true) },
      ] },
    ])
    await loader.await()
    await until(() => gate()?.enabled === true, 'bundle child did not enable egress')
    const bundle = loader.resolve('synthetic-bundle')
    await bundle.fiber.dispose()
    assert.equal(gate()?.enabled, false, 'parent bundle disposal must await child external OFF')
    assert.equal(JSON.parse(readFileSync(configPath, 'utf8')).egressTransforms.find(item => item.id === 'turnfold').enabled, false)
    return { actualLoader: true, volatileChanges: changes.length, starts, reloads, pluginDisable: true, bundleDispose: true }
  } finally {
    delete globalThis.__BILI_DSH_COMPACTION_VERDICT__
    for (const entry of [...loader.entries()]) await entry.fiber?.dispose()
    await ctx.fiber.dispose()
  }
}

if (process.env.TURNFOLD_REAL_LOADER_CHILD === '1') {
  process.stdout.write('TURNFOLD_LOADER_RESULT ' + JSON.stringify(await actualLoaderScenario()) + '\n')
} else {
  test('the actual Cordis loader commits volatile saves and awaits plugin and bundle OFF', {
    skip: !EXECUTABLE && 'Set TURNFOLD_DSH_EXECUTABLE to opt in to the isolated desktop-host integration',
    timeout: 30000,
  }, () => {
    assert.ok(existsSync(EXECUTABLE), 'TURNFOLD_DSH_EXECUTABLE does not point to an existing application')
    const child = spawnSync(EXECUTABLE, [SELF], {
      cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 25000,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', TURNFOLD_REAL_LOADER_CHILD: '1' },
    })
    assert.ifError(child.error)
    assert.equal(child.status, 0, child.stdout + '\n' + child.stderr)
    const match = child.stdout.match(/TURNFOLD_LOADER_RESULT (.+)/)
    assert.ok(match, 'the child must report completed lifecycle assertions: ' + child.stdout)
    const result = JSON.parse(match[1])
    assert.equal(result.actualLoader, true)
    assert.ok(result.volatileChanges >= 2)
    assert.equal(result.pluginDisable, true)
    assert.equal(result.bundleDispose, true)
  })
}
