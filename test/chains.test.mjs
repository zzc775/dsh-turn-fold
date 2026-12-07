import { test } from 'node:test'
import assert from 'node:assert/strict'

import { chains } from '../core/chains.js'
import { foldableItem, protectedItem } from '../core/item.js'

const user = () => foldableItem('user', 'text', [], 10, { role: 'user' })
const assistant = (refs = []) => foldableItem('assistant', 'text', refs, 10, { role: 'assistant' }, null, 1, null, true)
const call = id => foldableItem('assistant', 'tool-call', [id], 10, { role: 'assistant' }, null, 1, null, false)
const result = id => foldableItem('tool', 'tool-result', [id], 10, { role: 'tool' })
const opaque = () => protectedItem('assistant', 'opaque', 10, {}, 'opaque-block')

test('a plain turn is one foldable chain', () => {
  const list = chains([user(), assistant()])
  assert.deepEqual(list.map(c => [c.start, c.end, c.foldable]), [[0, 0, true], [1, 1, true]])
})

test('a tool call and its result form one chain', () => {
  const list = chains([call('a'), result('a')])
  assert.deepEqual(list.map(c => [c.start, c.end, c.foldable]), [[0, 1, true]])
})

test('a call without a result is protected', () => {
  const list = chains([call('a')])
  assert.equal(list[0].foldable, false)
  assert.equal(list[0].reason, 'unpaired-call')
})

test('a result without a call is protected', () => {
  const list = chains([result('a')])
  assert.equal(list[0].foldable, false)
  assert.equal(list[0].reason, 'orphan-result')
})

test('a duplicated call id is protected rather than guessed', () => {
  const list = chains([call('a'), call('a'), result('a')])
  assert.equal(list[0].foldable, false)
  assert.equal(list[0].reason, 'unpaired-call')
})

test('a result before its call is protected', () => {
  const list = chains([result('a'), call('a')])
  assert.equal(list[0].foldable, false)
})

test('a protected item inside a pairing span protects the span', () => {
  const list = chains([call('a'), opaque(), result('a')])
  assert.equal(list[0].foldable, false)
})

test('grouped items are archived together', () => {
  const g = 'turn-1'
  const items = [
    foldableItem('assistant', 'reasoning', [], 5, {}, {}, 1, g),
    foldableItem('assistant', 'text', [], 5, {}, {}, 1, g, true),
    foldableItem('assistant', 'tool-call', ['a'], 5, {}, {}, 1, g),
    foldableItem('tool', 'tool-result', ['a'], 5, {}, {}, 1, g),
  ]
  const list = chains(items)
  assert.equal(list.length, 1)
  assert.deepEqual([list[0].start, list[0].end, list[0].foldable], [0, 3, true])
})

test('a protected member protects the whole group', () => {
  const g = 'turn-1'
  const items = [
    foldableItem('assistant', 'text', [], 5, {}, {}, 1, g, true),
    protectedItem('assistant', 'opaque', 5, {}, 'opaque-block', g),
  ]
  const list = chains(items)
  assert.equal(list[0].foldable, false)
  assert.equal(list[0].reason, 'group-protected')
})

test('a group whose call escapes the group is protected', () => {
  const g = 'turn-1'
  const items = [
    foldableItem('assistant', 'tool-call', ['a'], 5, {}, {}, 1, g),
    foldableItem('tool', 'tool-result', ['a'], 5, {}, {}, 1, null),
  ]
  const list = chains(items)
  assert.equal(list[0].foldable, false)
  assert.equal(list[0].reason, 'result-outside-span')
})

test('chains tile the whole item list without gaps or overlap', () => {
  const items = [user(), assistant(), call('a'), result('a'), opaque(), user(), assistant()]
  const list = chains(items)
  let cursor = 0
  for (const chain of list) {
    assert.equal(chain.start, cursor)
    cursor = chain.end + 1
  }
  assert.equal(cursor, items.length)
})

test('chain units count assistant turns inside the span', () => {
  const list = chains([foldableItem('assistant', 'text', [], 5, {}, {}, 1, null, true), call('a'), result('a')])
  assert.equal(list[0].units, 1)
})
