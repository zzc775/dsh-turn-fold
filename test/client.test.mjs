import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = resolve(ROOT, 'client.js')

/**
 * Load the browser artifact into a fake module loader.
 *
 * The stand-ins mirror the real services closely enough to prove registration
 * shape: a keyed slot registry, a namespace locale, and a config-form provider.
 */
function loadClient() {
  let captured
  const window = {
    __ModuleLoader__: {
      load({ id, factory }) {
        captured = { id, plugin: factory(require) }
      },
    },
  }
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: initial => [initial, () => {}],
    useEffect: () => {},
    useId: () => 'test',
  }
  const require = name => {
    if (name === 'react') return React
    throw new Error(`unexpected require(${name})`)
  }
  // eslint-disable-next-line no-new-func
  const run = new Function('window', 'require', `${readFileSync(CLIENT, 'utf8')}\n`)
  run(window, require)
  return captured
}

function realCtx() {
  const registered = []
  const effects = []
  const locales = new Map()
  const formRequests = []
  const snapshot = {
    status: 'ready',
    value: {
      enabled: true, providers: [], foldAtUnits: 60, keepRecentUnits: 12,
      placement: '', overhead: 0.02, retryOnLimitError: true, maxLimitRetries: 2,
      autoRegister: true, diagnostics: true,
    },
    revision: 3,
  }
  const ctx = {
    slots: {
      // The real registry returns a disposer from `inject`, which is what makes
      // `ctx.effect(() => ctx.slots.inject(...))` a disposable registration.
      inject(name, callback) { callback(); return () => {} },
      register(options, component) { registered.push({ options, component }); return () => {} },
    },
    locale: {
      register(namespace, dictionaries) { locales.set(namespace, dictionaries) },
    },
    configForms: {
      get(entryId) {
        formRequests.push(entryId)
        return {
          getSnapshot: () => snapshot,
          subscribe: () => () => {},
          mutate: async () => true,
        }
      },
    },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') effects.push(dispose)
      return () => {}
    },
  }
  return { ctx, registered, locales, effects, formRequests }
}

test('the client artifact registers under the package name', () => {
  assert.equal(loadClient().id, 'dsh-turn-fold')
})

test('the client injects slots, locale and configForms', () => {
  const { plugin } = loadClient()
  assert.deepEqual([...plugin.inject].sort(), ['configForms', 'locale', 'slots'])
})

test('the settings page registers on the bundle, keyed by the package name', () => {
  const { plugin } = loadClient()
  const { ctx, registered } = realCtx()
  plugin.apply(ctx)
  assert.equal(registered.length, 1)
  // The bundle's own page. Registering under `plugins.row.config` keys a single
  // row inside the bundle and leaves the bundle page empty.
  assert.equal(registered[0].options.name, 'plugins.bundle.config')
  assert.equal(registered[0].options.key, 'dsh-turn-fold')
  assert.equal(registered[0].options.locale, 'turn-fold')
  assert.equal(typeof registered[0].component, 'function')
})

test('the settings page reads the config form for its own row', () => {
  const { plugin } = loadClient()
  const { ctx, formRequests } = realCtx()
  plugin.apply(ctx)
  assert.deepEqual(formRequests, ['turn-fold'],
    'the entry id must match the row id declared by cordis.patch.yml')
})

test('the row id matches the id the bundle patch declares', () => {
  const patch = readFileSync(resolve(ROOT, 'cordis.patch.yml'), 'utf8')
  const declared = [...patch.matchAll(/^\s*-\s*id:\s*(\S+)/gm)].map(match => match[1])
  const { plugin } = loadClient()
  const { ctx, formRequests } = realCtx()
  plugin.apply(ctx)
  assert.ok(declared.includes(formRequests[0]),
    `row id "${formRequests[0]}" is not declared by cordis.patch.yml (declared: ${declared.join(', ')})`)
})

test('the page renders the injected shared form rather than fetching one', () => {
  const { plugin } = loadClient()
  const { ctx, registered } = realCtx()
  plugin.apply(ctx)
  const injected = registered[0].options.inject()
  assert.ok(injected.sharedForm, 'the shared form must be provided to the component')
  assert.equal(typeof injected.sharedForm.getSnapshot, 'function')
})

test('the client registers its locale dictionaries', () => {
  const { plugin } = loadClient()
  const { ctx, locales } = realCtx()
  plugin.apply(ctx)
  const dictionaries = locales.get('turn-fold')
  assert.ok(dictionaries, 'the namespace must be registered')
  assert.ok(dictionaries.zh && dictionaries.en, 'both locales must be supplied')
})

test('the two locales expose exactly the same keys', () => {
  const { plugin } = loadClient()
  const { ctx, locales } = realCtx()
  plugin.apply(ctx)
  const { zh, en } = locales.get('turn-fold')
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
})

test('registration is wrapped in an effect so it can be disposed', () => {
  const { plugin } = loadClient()
  const { ctx, effects } = realCtx()
  plugin.apply(ctx)
  assert.ok(effects.length >= 1, 'the slot registration must register a cleanup')
})

test('the client never requires anything but react', () => {
  const text = readFileSync(CLIENT, 'utf8')
  const requires = [...text.matchAll(/require\('([^']+)'\)/g)].map(match => match[1])
  assert.deepEqual([...new Set(requires)], ['react'])
})
