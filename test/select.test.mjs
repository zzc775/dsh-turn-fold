import { test } from 'node:test'
import assert from 'node:assert/strict'

import { selectPrefix } from '../core/select.js'
import { foldableItem, protectedItem } from '../core/item.js'

const turn = refs => foldableItem('assistant', 'text', refs, 10, { role: 'assistant' }, null, 1, null, true)

/** `n` plain assistant turns. */
const turns = n => Array.from({ length: n }, () => turn([]))

test('keeping zero recent units selects every foldable chain', () => {
  const { spans } = selectPrefix(turns(5), { keepRecentUnits: 0 })
  assert.equal(spans.length, 5)
})

test('keeping recent units leaves the tail untouched', () => {
  const { spans, keptUnits } = selectPrefix(turns(5), { keepRecentUnits: 2 })
  assert.deepEqual(spans.map(s => s.start), [0, 1, 2])
  assert.equal(keptUnits, 2)
})

test('keeping more units than exist selects nothing', () => {
  const { spans } = selectPrefix(turns(3), { keepRecentUnits: 10 })
  assert.deepEqual(spans, [])
})

test('a protected chain is skipped without stopping the fold around it', () => {
  const items = [turn([]), protectedItem('assistant', 'opaque', 10, {}, 'opaque-block'), turn([]), turn([])]
  const { spans } = selectPrefix(items, { keepRecentUnits: 1 })
  // The protected item at index 1 never folds, but index 0 still can.
  assert.deepEqual(spans.map(s => s.start), [0, 2])
})

test('spans never overlap and stay ordered', () => {
  const items = [turn([]), turn(['a']), turn([]), turn([]), turn([])]
  const { spans } = selectPrefix(items, { keepRecentUnits: 0 })
  let cursor = -1
  for (const span of spans) {
    assert.ok(span.start > cursor)
    cursor = span.end
  }
})

test('negative keepRecentUnits is clamped to zero', () => {
  const { spans } = selectPrefix(turns(3), { keepRecentUnits: -5 })
  assert.equal(spans.length, 3)
})
