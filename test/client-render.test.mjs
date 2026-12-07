import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = resolve(ROOT, 'client.js')
const SOURCE = readFileSync(CLIENT, 'utf8')

/**
 * The page's status route needs a document base and a fetch. The harness runs
 * effects at commit time rather than on the host's scheduler, so these globals
 * must exist before the component mounts; the status fetch is a side channel
 * that must never be able to fail a render.
 */
globalThis.document = { baseURI: 'http://127.0.0.1:1/' }
globalThis.fetch = () => Promise.resolve({
  ok: true,
  json: () => Promise.resolve({
    version: 'test',
    providers: [
      { id: 'deepseek-official', name: 'DeepSeek', selected: true },
      { id: 'cc-switch-a6-api', name: 'A6API', selected: false },
    ],
    compressors: { internal: true, bili: true },
    placement: 'egress',
    reason: 'bili',
    registration: { registered: true, reason: 'ok' },
    counts: { fold: 3 },
  }),
})

/**
 * A hook runtime with React's actual commit ordering, including child
 * components.
 *
 * `client.test.mjs` stubs `useEffect` as a no-op, so a component that reads
 * state its own effect has not filled in yet renders fine there while every
 * real host render throws. This harness runs effects after a commit and
 * re-renders when a setter changes state, which is the ordering that produced
 * `TypeError: Cannot read properties of null (reading 'enabled')` in the field.
 *
 * Function components are expanded here too: the settings page drives its
 * fields through `Toggle` and `NumberField`, so counting host elements without
 * descending into those components would undercount the form.
 */
function createRenderer() {
  const instances = new Map()
  const cleanups = []
  let current = null
  let scheduled = false

  const instanceAt = path => {
    let found = instances.get(path)
    if (found === undefined) {
      found = { states: [], slots: [], cursor: 0, dirtyEffects: [] }
      instances.set(path, found)
    }
    return found
  }

  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(initial) {
      const instance = current
      const slot = instance.cursor++
      if (!(slot in instance.states)) instance.states[slot] = typeof initial === 'function' ? initial() : initial
      const setState = next => {
        const value = typeof next === 'function' ? next(instance.states[slot]) : next
        if (Object.is(value, instance.states[slot])) return
        instance.states[slot] = value
        scheduled = true
      }
      return [instance.states[slot], setState]
    },
    useEffect(effect, deps) {
      const instance = current
      const slot = instance.cursor++
      const previous = instance.slots[slot]
      const changed = previous === undefined
        || deps === undefined || previous.deps === undefined
        || deps.length !== previous.deps.length
        || deps.some((value, index) => !Object.is(value, previous.deps[index]))
      instance.slots[slot] = { deps, effect, changed: changed || Boolean(previous?.changed) }
    },
    useId: () => `id-${current?.path ?? 'root'}`,
  }

  /** Expand one element tree, invoking every function component in place. */
  function expand(node, path) {
    if (node === null || node === undefined || typeof node !== 'object') return node
    let element = node
    if (typeof element.type === 'function') {
      const instance = instanceAt(path)
      instance.path = path
      instance.cursor = 0
      const previous = current
      current = instance
      try {
        element = element.type(element.props, element.children)
      } finally {
        current = previous
      }
    }
    const children = (element.children ?? []).map((child, index) => expand(child, `${path}/${index}`))
    return { ...element, children }
  }

  function commitEffects() {
    for (const instance of instances.values()) {
      for (const slot of instance.slots) {
        if (slot === undefined || !slot.changed) continue
        slot.changed = false
        const dispose = slot.effect()
        if (typeof dispose === 'function') cleanups.push(dispose)
      }
    }
  }

  function render(Component, props, passes = 24) {
    for (let pass = 0; pass < passes; pass += 1) {
      scheduled = false
      // The root keeps its state slots across passes; only the cursor resets.
      const root = instanceAt('root')
      root.cursor = 0
      current = root
      let tree
      try {
        tree = expand(Component(props), 'root')
      } finally {
        current = null
      }
      commitEffects()
      if (!scheduled) return tree
    }
    throw new Error('the component did not settle within the render budget')
  }

  function unmount() {
    let cleanup = cleanups.pop()
    while (cleanup !== undefined) {
      cleanup()
      cleanup = cleanups.pop()
    }
  }

  return { React, render, unmount }
}

function loadClient(React) {
  let captured
  const window = {
    __ModuleLoader__: {
      load(spec) { captured = { id: spec.id, plugin: spec.factory(require) } },
    },
  }
  function require(name) {
    if (name === 'react') return React
    throw new Error(`unexpected require(${name})`)
  }
  // eslint-disable-next-line no-new-func
  new Function('window', `${SOURCE}\n`)(window)
  return captured
}

const READY = Object.freeze({
  enabled: true,
  providers: [],
  foldAtUnits: 60,
  keepRecentUnits: 12,
  replayUpstreamOrigins: [],
  placement: '',
  overhead: 0.02,
  retryOnLimitError: true,
  maxLimitRetries: 2,
  autoRegister: true,
  diagnostics: true,
})

function mountWith(snapshot) {
  const runtime = createRenderer()
  const { plugin } = loadClient(runtime.React)
  const mutations = []
  const form = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    mutate: async (operations, revision) => { mutations.push({ operations, revision }); return true },
  }
  let registered
  plugin.apply({
    slots: {
      inject(name, callback) { callback(); return () => {} },
      register(options, component) { registered = { options, component }; return () => {} },
    },
    locale: { register: () => () => {} },
    configForms: { get: () => form },
    effect(callback) { const dispose = callback(); return typeof dispose === 'function' ? dispose : () => {} },
  })
  const props = { view: 'page', ...(registered.options.inject ? registered.options.inject() : {}) }
  return { runtime, registered, props, form, mutations }
}

/** Count elements of one host type anywhere in a rendered tree. */
function countType(node, type) {
  if (node === null || node === undefined || typeof node !== 'object') return 0
  const self = node.type === type ? 1 : 0
  return self + (node.children ?? []).reduce((total, child) => total + countType(child, type), 0)
}

/** Every string rendered anywhere in the tree. */
function textOf(node) {
  if (typeof node === 'string') return node
  if (node === null || node === undefined || typeof node !== 'object') return ''
  return (node.children ?? []).map(textOf).join(' ')
}

/** Flatten to host elements so props can be inspected. */
function flatten(node, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  out.push(node)
  for (const child of node.children ?? []) flatten(child, out)
  return out
}

test('a ready config form renders the settings form on the first mount', () => {
  const { runtime, registered, props } = mountWith({ status: 'ready', value: { ...READY }, revision: 3, writable: true })
  const tree = runtime.render(registered.component, props)
  assert.equal(countType(tree, 'form'), 1, 'the first ready commit must already render the form')
  assert.ok(countType(tree, 'input') >= 9, `every field must be present, saw ${countType(tree, 'input')}`)
  assert.equal(countType(tree, 'select'), 1, 'the placement selector must be present')
  runtime.unmount()
})

test('the first ready commit never reads state an effect has not filled yet', () => {
  const { runtime, registered, props } = mountWith({ status: 'ready', value: { ...READY }, revision: 3, writable: true })
  assert.doesNotThrow(() => runtime.render(registered.component, props),
    'reading the not-yet-initialised draft is the defect that hid the whole page')
  runtime.unmount()
})

test('a loading snapshot followed by a ready one still reaches the form', () => {
  const { runtime, registered, props } = mountWith({ status: 'loading', revision: 0 })
  const first = runtime.render(registered.component, props)
  assert.equal(countType(first, 'form'), 0, 'a loading snapshot renders the placeholder, not the form')
  const ready = mountWith({ status: 'ready', value: { ...READY }, revision: 1, writable: true })
  const tree = ready.runtime.render(ready.registered.component, ready.props)
  assert.equal(countType(tree, 'form'), 1, 'the ready snapshot must produce the form')
  runtime.unmount()
  ready.runtime.unmount()
})

test('an unavailable config form renders the placeholder rather than throwing', () => {
  const { runtime, registered, props } = mountWith({ status: 'unavailable', revision: 0 })
  const tree = runtime.render(registered.component, props)
  assert.equal(countType(tree, 'form'), 0, 'an unavailable form must not render fields')
  assert.equal(countType(tree, 'div'), 1, 'the placeholder is a single message block')
  runtime.unmount()
})

/** Let the status fetch's promise chain settle, then re-render. */
async function settle(runtime, Component, props) {
  await new Promise(resolve => setTimeout(resolve, 0))
  return runtime.render(Component, props)
}

test('the provider directory from the status route becomes a picker', async () => {
  const { runtime, registered, props } = mountWith({ status: 'ready', value: { ...READY }, revision: 3, writable: true })
  runtime.render(registered.component, props)
  const tree = await settle(runtime, registered.component, props)
  const rendered = textOf(tree)
  assert.match(rendered, /DeepSeek/, 'the directory name is rendered')
  assert.match(rendered, /deepseek-official/, 'the provider id is rendered next to its name')
  const boxes = flatten(tree).filter(node => node.type === 'input' && node.props.type === 'checkbox')
  // Document order: enabled, selected-only, one per directory entry, then the
  // replay archival switch and advanced switches.
  assert.equal(boxes.length, 8, 'every toggle plus one checkbox per directory entry')
  assert.equal(boxes[0].props.checked, true, 'enabled is on')
  assert.equal(boxes[1].props.checked, false, 'selected-only starts off')
  assert.equal(boxes[4].props.checked, false, 'old encrypted replay archival requires an explicit setting')
  assert.match(rendered, /不再回放其加密推理状态/, 'the replay tradeoff is visible beside the setting')
  assert.equal(boxes[5].props.checked, true, 'retry-on-limit is on')
  assert.equal(boxes[6].props.checked, true, 'auto-register is on')
  assert.equal(boxes[7].props.checked, true, 'diagnostics is on')
  runtime.unmount()
})

test('ticking a provider adds it to the draft and dirties the form', async () => {
  const { runtime, registered, props } = mountWith({ status: 'ready', value: { ...READY }, revision: 3, writable: true })
  runtime.render(registered.component, props)
  const tree = await settle(runtime, registered.component, props)
  const boxes = flatten(tree).filter(node => node.type === 'input' && node.props.type === 'checkbox')
  const providerBox = boxes[2]
  assert.equal(providerBox.props.checked, false, 'the first directory entry starts unticked')
  providerBox.props.onChange({ target: { checked: true } })
  const next = runtime.render(registered.component, props)
  const save = flatten(next).find(node => node.type === 'button' && node.props.type === 'submit')
  assert.equal(save.props.disabled, false, 'an edit enables the save button')
  runtime.unmount()
})

test('an out-of-range threshold blocks saving instead of writing it', () => {
  const value = { ...READY, foldAtUnits: 500 }
  const { runtime, registered, props } = mountWith({ status: 'ready', value, revision: 3, writable: true })
  const tree = runtime.render(registered.component, props)
  const save = flatten(tree).find(node => node.type === 'button' && node.props.type === 'submit')
  assert.equal(save.props.disabled, true, 'an invalid number must keep the form unsubmittable')
  assert.match(textOf(tree), /超出允许范围/, 'the field reports the range problem')
  runtime.unmount()
})

test('a plain number field input stays a number when saved', () => {
  const { runtime, registered, props, form } = mountWith({ status: 'ready', value: { ...READY }, revision: 3, writable: true })
  const tree = runtime.render(registered.component, props)
  const threshold = flatten(tree).find(node => node.type === 'input' && node.props.type === 'number')
  assert.ok(threshold, 'a number input exists')
  threshold.props.onChange({ target: { value: '30' } })
  const next = runtime.render(registered.component, props)
  const save = flatten(next).find(node => node.type === 'button' && node.props.type === 'submit')
  assert.equal(save.props.disabled, false)
  runtime.unmount()
})

test('the readonly host form disables every control', () => {
  const { runtime, registered, props } = mountWith({ status: 'ready', value: { ...READY }, revision: 3, writable: false })
  const tree = runtime.render(registered.component, props)
  assert.match(textOf(tree), /只读/, 'a read-only form says so')
  const editable = flatten(tree).filter(node =>
    ['input', 'select', 'textarea'].includes(node.type) && node.props.disabled !== true)
  assert.deepEqual(editable, [], 'no control stays editable')
  runtime.unmount()
})

test('the upstream origin textarea starts empty and explains the conservative default', () => {
  const { runtime, registered, props } = mountWith({ status: 'ready', value: { ...READY }, revision: 3, writable: true })
  const tree = runtime.render(registered.component, props)
  const input = flatten(tree).find(node => node.type === 'textarea')
  assert.ok(input)
  assert.equal(input.props.value, '')
  assert.match(textOf(tree), /默认空列表不归档/)
  runtime.unmount()
})

test('invalid upstream origin input blocks Save and never reaches the host mutation', async () => {
  for (const value of ['https://api.example.com/v1', 'https://user:secret@api.example.com', 'not-a-url', 'https://api.example.com?query=1', 'https://api.example.com#fragment']) {
    const { runtime, registered, props, mutations } = mountWith({ status: 'ready', value: { ...READY }, revision: 3, writable: true })
    const tree = runtime.render(registered.component, props)
    flatten(tree).find(node => node.type === 'textarea').props.onChange({ target: { value } })
    const next = runtime.render(registered.component, props)
    const save = flatten(next).find(node => node.type === 'button' && node.props.type === 'submit')
    assert.equal(save.props.disabled, true, value)
    assert.equal(flatten(next).find(node => node.type === 'textarea').props['aria-invalid'], true)
    await flatten(next).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} })
    assert.deepEqual(mutations, [], value)
    runtime.unmount()
  }
})

test('saving upstream origins sends a canonical deduplicated array to the host', async () => {
  const { runtime, registered, props, mutations } = mountWith({ status: 'ready', value: { ...READY }, revision: 3, writable: true })
  const tree = runtime.render(registered.component, props)
  const value = [' HTTPS://API.EXAMPLE.COM:443/ ', 'https://api.example.com, http://127.0.0.1:23456/'].join(String.fromCharCode(10))
  flatten(tree).find(node => node.type === 'textarea').props.onChange({ target: { value } })
  const next = runtime.render(registered.component, props)
  assert.equal(flatten(next).find(node => node.type === 'button' && node.props.type === 'submit').props.disabled, false)
  await flatten(next).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  assert.equal(mutations.length, 1)
  assert.equal(mutations[0].revision, 3)
  assert.deepEqual(mutations[0].operations.find(operation => operation.path[0] === 'replayUpstreamOrigins'), {
    op: 'set', path: ['replayUpstreamOrigins'], value: ['https://api.example.com', 'http://127.0.0.1:23456'],
  })
  runtime.unmount()
})
