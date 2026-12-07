import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createDiagnostics, DIAGNOSTIC_CAP, DIAGNOSTIC_KINDS } from '../diagnostics.js'

test('records are appended and readable', () => {
  const diagnostics = createDiagnostics({ enabled: () => true })
  diagnostics.record('requests', { placement: 'egress', messages: 12 })
  const [record] = diagnostics.snapshot()
  assert.equal(record.kind, 'requests')
  assert.equal(record.placement, 'egress')
  assert.equal(record.messages, 12)
  assert.equal(record.seq, 1)
})

test('the buffer is bounded', () => {
  const diagnostics = createDiagnostics({ enabled: () => true })
  for (let i = 0; i < DIAGNOSTIC_CAP + 20; i++) diagnostics.record('folds', { attempt: i })
  assert.equal(diagnostics.snapshot().length, DIAGNOSTIC_CAP)
})

test('the newest record is last', () => {
  const diagnostics = createDiagnostics({ enabled: () => true })
  for (let i = 0; i < 3; i++) diagnostics.record('folds', { attempt: i })
  const records = diagnostics.snapshot()
  assert.equal(records.at(-1).attempt, 2)
})

test('an unknown kind is ignored', () => {
  const diagnostics = createDiagnostics({ enabled: () => true })
  diagnostics.record('not-a-kind', { attempt: 1 })
  assert.equal(diagnostics.snapshot().length, 0)
})

test('disabling stops recording', () => {
  const diagnostics = createDiagnostics({ enabled: () => false })
  diagnostics.record('folds', { attempt: 1 })
  assert.equal(diagnostics.snapshot().length, 0)
})

test('message text never reaches the buffer', () => {
  const diagnostics = createDiagnostics({ enabled: () => true })
  const long = 'x'.repeat(500)
  diagnostics.record('failed', { attempt: 1, outcome: long, error: { message: 'secret' } })
  const [record] = diagnostics.snapshot()
  assert.equal(record.outcome, undefined, 'long strings are dropped')
  assert.equal(record.error, undefined, 'objects are dropped')
})

test('numeric and short string fields survive', () => {
  const diagnostics = createDiagnostics({ enabled: () => true })
  diagnostics.record('folds', { attempt: 2, trigger: 'threshold', folded: true, growth: 0.016 })
  const [record] = diagnostics.snapshot()
  assert.equal(record.attempt, 2)
  assert.equal(record.trigger, 'threshold')
  assert.equal(record.folded, true)
  assert.equal(record.growth, 0.016)
})

test('counts cover every declared kind', () => {
  const diagnostics = createDiagnostics({ enabled: () => true })
  diagnostics.record('folds', {})
  diagnostics.record('folds', {})
  const counts = diagnostics.counts()
  assert.deepEqual(Object.keys(counts).sort(), [...DIAGNOSTIC_KINDS].sort())
  assert.equal(counts.folds, 2)
  assert.equal(counts.requests, 0)
})

test('dispose clears the buffer', () => {
  const diagnostics = createDiagnostics({ enabled: () => true })
  diagnostics.record('folds', {})
  diagnostics.dispose()
  assert.equal(diagnostics.snapshot().length, 0)
})

test('a snapshot is a copy, not the live buffer', () => {
  const diagnostics = createDiagnostics({ enabled: () => true })
  diagnostics.record('folds', { attempt: 1 })
  const snapshot = diagnostics.snapshot()
  snapshot[0].attempt = 99
  assert.equal(diagnostics.snapshot()[0].attempt, 1)
})
