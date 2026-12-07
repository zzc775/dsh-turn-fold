import { test } from 'node:test'
import assert from 'node:assert/strict'

import { unitsOf, measure } from '../core/units.js'
import { foldableItem, protectedItem } from '../core/item.js'

const user = (chars = 10) => foldableItem('user', 'text', [], chars, { role: 'user' })
const assistant = (chars = 10, refs = []) =>
  foldableItem('assistant', 'text', refs, chars, { role: 'assistant' }, null, 1, null, true)
const call = (id, chars = 10) =>
  foldableItem('assistant', 'tool-call', [id], chars, { role: 'assistant' }, null, 1, null, false)
const result = (id, chars = 10) => foldableItem('tool', 'tool-result', [id], chars, { role: 'tool' })

test('unitsOf counts assistant turns, not tool steps', () => {
  const items = [user(), assistant(), call('a'), result('a'), assistant()]
  assert.equal(unitsOf(items), 2)
})

test('unitsOf ignores user, tool and system items', () => {
  const items = [user(), user(), protectedItem('system', 'text', 5, {}, 'system-role'), result('x')]
  assert.equal(unitsOf(items), 0)
})

test('block mode keeps the legacy per-block accounting', () => {
  const item = foldableItem('assistant', 'text', [], 10, {}, null, 4, null, true)
  assert.equal(unitsOf([item], 'block'), 4)
  assert.equal(unitsOf([item], 'message'), 1)
})

test('block mode floors at one unit per assistant message', () => {
  const item = foldableItem('assistant', 'text', [], 0, {}, null, 0, null, true)
  assert.equal(unitsOf([item], 'block'), 1)
})

test('measure aggregates the counters core reports', () => {
  const items = [user(4), assistant(6), call('a', 8), result('a', 10),
    protectedItem('assistant', 'opaque', 12, {}, 'opaque-block')]
  const out = measure(items)
  assert.equal(out.items, 5)
  assert.equal(out.chars, 40)
  assert.equal(out.units, 1)
  assert.equal(out.assistant, 3)
  assert.equal(out.toolCalls, 1)
  assert.equal(out.toolResults, 1)
  assert.equal(out.opaque, 1)
  assert.equal(out.foldable, 4)
})
