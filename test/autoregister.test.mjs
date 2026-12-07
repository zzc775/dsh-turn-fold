import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ensureRegistered, registrationUsable, retryable, AUTO_REASONS } from '../autoregister.js'
import { readSettings } from '../settings.js'

/** A stub adapter that answers each action from a script. */
function stubAdapter(script) {
  const calls = []
  return {
    calls,
    async run(action) {
      calls.push(action)
      const answer = script[action]
      if (answer === undefined) throw new Error(`unexpected action ${action}`)
      return typeof answer === 'function' ? answer() : answer
    },
    async dispose() {},
  }
}

const settings = readSettings({ autoRegister: true })
const biliLive = { internal: false, bili: true, biliRuntime: true, biliRegistered: false }
const biliAbsent = { internal: false, bili: false, biliRuntime: false, biliRegistered: false }

const configured = {
  status: 200,
  body: {
    adapter: 'billion-context', state: 'restart-required', registered: true,
    canConfigure: true, canRemove: true, configPath: '/c.json', configSource: 'default',
    runtime: 'restart-required', moduleVerified: true, enabled: true, overhead: 0.02, code: null,
  },
}

test('an absent compressor means nothing is registered and nothing is written', async () => {
  const adapter = stubAdapter({})
  const outcome = await ensureRegistered(settings, biliAbsent, { adapter })
  assert.equal(outcome.registered, false)
  assert.equal(outcome.reason, AUTO_REASONS.BILI_ABSENT)
  assert.deepEqual(adapter.calls, [], 'no config may be touched when bili is absent')
})

test('auto-register can be turned off', async () => {
  const adapter = stubAdapter({})
  const outcome = await ensureRegistered(readSettings({ autoRegister: false }), biliLive, { adapter })
  assert.equal(outcome.reason, AUTO_REASONS.DISABLED)
  assert.deepEqual(adapter.calls, [])
})

test('a first run registers the plugin', async () => {
  const adapter = stubAdapter({
    status: { status: 200, body: { state: 'unconfigured', registered: false, configPath: '/c.json' } },
    configure: configured,
  })
  const outcome = await ensureRegistered(settings, biliLive, { adapter })
  assert.equal(outcome.registered, true)
  assert.equal(outcome.reason, AUTO_REASONS.REGISTERED)
  assert.deepEqual(adapter.calls, ['status', 'configure'])
})

test('an already registered plugin is left alone', async () => {
  const adapter = stubAdapter({
    status: { status: 200, body: { ...configured.body, code: null } },
  })
  const outcome = await ensureRegistered(settings, biliLive, { adapter })
  assert.equal(outcome.registered, true)
  assert.equal(outcome.reason, AUTO_REASONS.PRESENT)
  assert.deepEqual(adapter.calls, ['status'], 'configure must not run when the entry is already correct')
})

test('changed settings rewrite the existing entry', async () => {
  const adapter = stubAdapter({
    status: { status: 200, body: { ...configured.body, overhead: 0.5, code: 'settings-changed' } },
    configure: configured,
  })
  const outcome = await ensureRegistered(settings, biliLive, { adapter })
  assert.equal(outcome.registered, true)
  assert.deepEqual(adapter.calls, ['status', 'configure'])
})

test('changed source rewrites the verified entry even if settings did not change', async () => {
  const adapter = stubAdapter({
    status: { status: 200, body: { ...configured.body, code: 'source-changed' } },
    configure: configured,
  })
  const outcome = await ensureRegistered(settings, biliLive, { adapter })
  assert.equal(outcome.registered, true)
  assert.equal(outcome.reason, AUTO_REASONS.REGISTERED)
  assert.deepEqual(adapter.calls, ['status', 'configure'])
})

test('an unverified entry is never accepted as already registered', async () => {
  const adapter = stubAdapter({
    status: { status: 200, body: { ...configured.body, moduleVerified: false, code: null } },
  })
  const outcome = await ensureRegistered(settings, biliLive, { adapter })
  assert.equal(outcome.registered, false)
  assert.equal(outcome.reason, AUTO_REASONS.CONFLICT)
  assert.deepEqual(adapter.calls, ['status'])
})

test('a conflict is reported, never overwritten', async () => {
  const adapter = stubAdapter({
    status: { status: 200, body: { state: 'conflict', registered: true, moduleVerified: false, code: 'module-conflict', configPath: '/c.json' } },
  })
  const outcome = await ensureRegistered(settings, biliLive, { adapter })
  assert.equal(outcome.registered, false)
  assert.equal(outcome.reason, AUTO_REASONS.CONFLICT)
  assert.deepEqual(adapter.calls, ['status'], 'a conflict must not reach configure')
})

test('a foreign entry claiming our id is not adopted', async () => {
  const adapter = stubAdapter({
    status: { status: 200, body: { state: 'error', registered: true, moduleVerified: false, code: 'registration-conflict' } },
  })
  const outcome = await ensureRegistered(settings, biliLive, { adapter })
  assert.equal(outcome.registered, false)
  assert.equal(outcome.reason, AUTO_REASONS.CONFLICT)
})

test('a failed configure is reported, not thrown', async () => {
  const adapter = stubAdapter({
    status: { status: 200, body: { state: 'unconfigured', registered: false } },
    configure: { status: 500, body: { state: 'error', registered: false, code: 'operation-failed' } },
  })
  const outcome = await ensureRegistered(settings, biliLive, { adapter })
  assert.equal(outcome.registered, false)
  assert.equal(outcome.reason, AUTO_REASONS.FAILED)
  assert.equal(outcome.code, 'operation-failed')
})

test('a thrown adapter is contained', async () => {
  const adapter = stubAdapter({ status: () => { throw new Error('boom') } })
  const outcome = await ensureRegistered(settings, biliLive, { adapter })
  assert.equal(outcome.registered, false)
  assert.equal(outcome.reason, AUTO_REASONS.FAILED)
})

test('registrationUsable is the single gate for the egress placement', () => {
  assert.equal(registrationUsable({ registered: true }), true)
  assert.equal(registrationUsable({ registered: false }), false)
  assert.equal(registrationUsable(null), false)
  assert.equal(registrationUsable(undefined), false)
})

test('a racing startup is retryable, a settled outcome is not', () => {
  // bili can come up a few seconds after DSH; an absent compressor is a
  // transient answer, so the caller keeps watching instead of giving up.
  assert.equal(retryable({ registered: false, reason: AUTO_REASONS.BILI_ABSENT }), true)
  assert.equal(retryable({ registered: false, reason: AUTO_REASONS.FAILED }), true)
  // These cannot improve by probing again.
  assert.equal(retryable({ registered: true, reason: AUTO_REASONS.REGISTERED }), false)
  assert.equal(retryable({ registered: true, reason: AUTO_REASONS.PRESENT }), false)
  assert.equal(retryable({ registered: false, reason: AUTO_REASONS.CONFLICT }), false)
  assert.equal(retryable({ registered: false, reason: AUTO_REASONS.DISABLED }), false)
  assert.equal(retryable(null), true)
})
