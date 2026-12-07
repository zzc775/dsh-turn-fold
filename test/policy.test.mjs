import { test } from 'node:test'
import assert from 'node:assert/strict'

import { detectCompressors, hasBiliRuntime, hasInternalCompaction } from '../detect.js'
import { choosePlacement, PLACEMENTS } from '../policy.js'
import { readSettings, isTurnLimitFailure, DEFAULTS } from '../settings.js'

// ── detection ─────────────────────────────────────────────────────────────

test('an absent ctx.compaction proves the internal compressor is unmounted', () => {
  assert.equal(hasInternalCompaction({}), false)
  assert.equal(hasInternalCompaction(undefined), false)
})

test('a present ctx.compaction proves the internal compressor is mounted', () => {
  assert.equal(hasInternalCompaction({ compaction: {} }), true)
})

test('a throwing ctx accessor is treated as absent, not as present', () => {
  const ctx = { get compaction() { throw new Error('not ready') } }
  assert.equal(hasInternalCompaction(ctx), false)
})

test('bili verdict marker is detected', () => {
  const scope = { __BILI_DSH_COMPACTION_VERDICT__: 'active' }
  assert.equal(hasBiliRuntime(scope), true)
})

test('bili intercept symbol is detected', () => {
  const scope = {}
  scope[Symbol.for('billion-context.native-fetch-intercept')] = {}
  assert.equal(hasBiliRuntime(scope), true)
})

test('an unrelated global does not look like bili', () => {
  assert.equal(hasBiliRuntime({ __BILI_DSH_COMPACTION_VERDICT__: 'inactive' }), false)
  assert.equal(hasBiliRuntime({}), false)
})

test('a registered egress entry counts as bili even without runtime markers', () => {
  const compressors = detectCompressors({}, { biliRuntime: false, egressRegistered: true })
  assert.equal(compressors.bili, true)
  assert.equal(compressors.biliRegistered, true)
})

test('detectCompressors reports the three sources separately', () => {
  const compressors = detectCompressors({ compaction: {} }, { biliRuntime: true })
  assert.deepEqual({ ...compressors }, {
    internal: true, bili: true, biliRuntime: true, biliRegistered: false,
  })
})

// ── placement ─────────────────────────────────────────────────────────────

const enabled = readSettings({ enabled: true })

const compressorsOf = (internal, bili) => ({ internal, bili, biliRuntime: bili, biliRegistered: false })

test('the compatibility matrix picks the documented placement', () => {
  // internal absent, bili absent -> stream
  assert.equal(choosePlacement(enabled, compressorsOf(false, false)).placement, 'stream')
  // internal present, bili absent -> stream
  assert.equal(choosePlacement(enabled, compressorsOf(true, false)).placement, 'stream')
  // internal disabled by bili, bili live -> egress
  assert.equal(choosePlacement(enabled, compressorsOf(false, true)).placement, 'egress')
  // internal absent, bili live -> egress
  assert.equal(choosePlacement(enabled, compressorsOf(true, true)).placement, 'egress')
})

test('bili always wins over the internal compressor', () => {
  assert.equal(choosePlacement(enabled, compressorsOf(true, true)).reason, 'external-compressor')
})

test('a disabled plugin never folds', () => {
  const settings = readSettings({ enabled: false })
  assert.equal(choosePlacement(settings, compressorsOf(true, true)).placement, 'off')
})

test('forcing stream while bili is live is overridden to egress', () => {
  const settings = readSettings({ placement: 'stream' })
  const choice = choosePlacement(settings, compressorsOf(true, true))
  assert.equal(choice.placement, 'egress')
  assert.equal(choice.reason, 'forced-stream-overridden')
})

test('forcing stream without bili is honoured', () => {
  const settings = readSettings({ placement: 'stream' })
  assert.equal(choosePlacement(settings, compressorsOf(false, false)).placement, 'stream')
})

test('forcing off is always honoured', () => {
  const settings = readSettings({ placement: 'off' })
  assert.equal(choosePlacement(settings, compressorsOf(true, true)).placement, 'off')
})

test('every placement the policy returns is a declared placement', () => {
  for (const internal of [false, true]) {
    for (const bili of [false, true]) {
      const { placement } = choosePlacement(enabled, compressorsOf(internal, bili))
      assert.ok(PLACEMENTS.includes(placement), `undeclared placement ${placement}`)
    }
  }
})

// ── settings ──────────────────────────────────────────────────────────────

test('defaults are applied when the config is empty', () => {
  assert.deepEqual({ ...readSettings({}) }, { ...DEFAULTS })
})

test('an unknown placement falls back to automatic selection', () => {
  assert.equal(readSettings({ placement: 'sideways' }).placement, '')
})

test('numeric settings are clamped to their declared range', () => {
  assert.equal(readSettings({ keepRecentUnits: -5 }).keepRecentUnits, 0)
  // Kept turns are an independent budget: a large value is legal, it simply
  // means the history must be longer before anything is old enough to fold.
  assert.equal(readSettings({ keepRecentUnits: 9999 }).keepRecentUnits, 500)
  assert.equal(readSettings({ foldAtUnits: 30, keepRecentUnits: 40 }).keepRecentUnits, 40)
  assert.equal(readSettings({ overhead: 5 }).overhead, 1)
  assert.equal(readSettings({ overhead: -1 }).overhead, 0)
  assert.equal(readSettings({ maxLimitRetries: 99 }).maxLimitRetries, 5)
})

test('non-boolean flags fall back rather than coerce', () => {
  assert.equal(readSettings({ enabled: 'yes' }).enabled, false)
  assert.equal(readSettings({ diagnostics: 1 }).diagnostics, false)
})

test('a live config getter is read once', () => {
  let calls = 0
  const config = { get enabled() { calls++; return true } }
  assert.equal(readSettings(config).enabled, true)
  assert.equal(calls, 1)
})

// ── error classification ──────────────────────────────────────────────────

test('the turn-limit error is recognised', () => {
  assert.equal(isTurnLimitFailure({ code: 'session_turn_limit_exceeded' }), true)
  assert.equal(isTurnLimitFailure({ message: 'reached 100 model turns' }), true)
  assert.equal(isTurnLimitFailure('已回复 100 轮'), true)
})

test('a context-window error never triggers the turn retry', () => {
  assert.equal(isTurnLimitFailure({ code: 'CONTEXT_WINDOW_EXCEEDED', message: 'context_length_exceeded: Your input exceeds the context window of this model.' }), false)
  assert.equal(isTurnLimitFailure('上下文窗口超出'), false)
})

test('unrelated failures are ignored', () => {
  assert.equal(isTurnLimitFailure({ code: 'auth' }), false)
  assert.equal(isTurnLimitFailure({ code: 'billing' }), false)
  assert.equal(isTurnLimitFailure(undefined), false)
  assert.equal(isTurnLimitFailure(42), false)
})
