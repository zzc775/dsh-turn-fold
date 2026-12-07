/**
 * Egress placement — bili's `egressTransforms` hook.
 *
 * This runs on the outbound request body **after** bili has finished all of its
 * session processing (fold blocks, shedding, compress loop) and **before**
 * transport (re-sign, v1Wrap, fetch). That position is the whole point: the
 * inbound body is byte-identical to what bili keyed its anchors on, so no block
 * loses its anchor and no history re-enters the wire unfolded.
 *
 * Contract (bili `docs/configuration.md`):
 *
 *   transform(ctx) -> undefined | { body?, headers?, reason? }
 *   ctx = { sessionId, upstreamUrl, method, url, headers, body, protocol, model, stage }
 *
 * `undefined` means "leave the body alone". Every failure path returns
 * `undefined`: a fold is never allowed to make a request unsendable.
 *
 * The same two thresholds as the stream placement apply: fold once the history
 * reaches `foldAtUnits` turns, and always respect the byte guard.
 *
 * This module must stay importable as a standalone ESM file. `scripts/bundle-egress.mjs`
 * inlines `core/` and `protocol/` into a single artifact for that reason — a
 * failed import is swallowed by bili's fail-open path and would look like the
 * plugin silently doing nothing.
 */

import { normalize, denormalize } from '../protocol/index.js'
import { pinUserEdges } from '../core/pin.js'
import { measure } from '../core/units.js'
import { planFold } from '../core/fold.js'
import { normalizeUpstreamOrigins } from '../core/origins.js'
import { readFile } from 'node:fs/promises'

// Only adapter-generated modules use the shared runtime switch. Unmanaged
// imports keep their historical standalone contract. A present gate fails closed.
const runtimeGate = /\/\.turnfold\/turnfold-[a-f0-9]{64}\.mjs$/u.test(new URL(import.meta.url).pathname)
  ? new URL('../.turnfold-runtime.json', import.meta.url) : null

async function runtimeAllowsFolding() {
  if (runtimeGate === null) return true
  try {
    const gate = JSON.parse(await readFile(runtimeGate, 'utf8'))
    return gate.enabled === true && Number.isFinite(gate.leaseExpiresAt) && gate.leaseExpiresAt > Date.now()
  } catch { return false }
}

export const EGRESS_ID = 'turnfold'
export const DEFAULT_FOLD_AT_UNITS = 60
export const DEFAULT_KEEP_RECENT_UNITS = 12
export const DEFAULT_REPLAY_UPSTREAM_ORIGINS = Object.freeze([])

function originOf(value) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.origin : null
  } catch { return null }
}

/** Body fields that carry the conversation, per wire protocol. */
const FIELDS = Object.freeze({
  responses: 'input',
  anthropic: 'messages',
})

/** The wire protocol a request body belongs to, or `null` when unrecognised. */
export function protocolOf(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null
  if (Array.isArray(body.input)) return 'responses'
  if (Array.isArray(body.messages)) return 'anthropic'
  return null
}

/**
 * Fold one parsed request body.
 *
 * Pure: no session, no history, no I/O. `body` is never mutated.
 *
 * @returns {{ body: object, stats: object } | { rejected: string }}
 */
export function foldBody(body, options = {}) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return { rejected: 'not-an-object' }
  const protocol = options.protocol ?? protocolOf(body)
  if (protocol === null) return { rejected: 'unknown-protocol' }
  const field = FIELDS[protocol]
  if (field === undefined || !Array.isArray(body[field])) return { rejected: 'missing-field' }

  // Server-side conversation state: the request is a delta, not a history.
  if (body.previous_response_id !== undefined || body.conversation !== undefined) {
    return { rejected: 'server-stateful' }
  }

  const foldCompletedReplay = options.foldCompletedReplay === true
  const parsed = normalize(protocol, body[field], { foldCompletedReplay })
  if (parsed === null) return { rejected: 'unsupported-protocol' }

  const plan = planFold(pinUserEdges(parsed.items), {
    foldAtUnits: Number.isFinite(options.foldAtUnits) ? options.foldAtUnits : DEFAULT_FOLD_AT_UNITS,
    // Opting into archival of old replay state always keeps a live tail with
    // its original reasoning/call protocol. Conservative legacy mode retains
    // the original zero-tail behavior unless explicitly configured otherwise.
    keepRecentUnits: Number.isFinite(options.keepRecentUnits)
      ? Math.max(0, Math.floor(options.keepRecentUnits))
      : foldCompletedReplay ? DEFAULT_KEEP_RECENT_UNITS : 0,
    overhead: options.overhead,
    purpose: options.purpose,
    alreadyFolded: options.alreadyFolded,
  })
  if (!plan.folded) {
    return { rejected: plan.reason, units: plan.before?.units ?? measure(parsed.items).units }
  }

  return { body: { ...body, [field]: denormalize(parsed.adapter, plan.items) }, stats: plan.stats }
}

/**
 * Create the transform object bili registers.
 *
 * `enabled`, `foldAtUnits` and `overhead` are captured at construction so a
 * running request never observes a half-applied configuration change.
 */
export function createEgressTransform(options = {}) {
  // The bili egress hook is global, whereas the DSH provider picker is not.
  // Only explicitly configured upstream origins may opt into replay archival.
  // An absent/invalid destination is never evidence that a request is selected.
  const replayOrigins = new Set(normalizeUpstreamOrigins(options.replayUpstreamOrigins))
  const settings = Object.freeze({
    enabled: options.enabled !== false,
    foldAtUnits: Number.isFinite(options.foldAtUnits) ? options.foldAtUnits : DEFAULT_FOLD_AT_UNITS,
    overhead: options.overhead,
    foldCompletedReplay: options.foldCompletedReplay === true,
    keepRecentUnits: Number.isFinite(options.keepRecentUnits) ? Math.max(0, Math.floor(options.keepRecentUnits)) : undefined,
  })

  return Object.freeze({
    id: EGRESS_ID,
    async transform(ctx) {
      if (settings.enabled !== true) return undefined
      if (!await runtimeAllowsFolding()) return undefined
      if (String(ctx?.method ?? '').toUpperCase() !== 'POST') return undefined
      // `loop` is bili's own compression loop: its body is mid-transformation.
      if (ctx?.stage !== 'initial' && ctx?.stage !== 'retry') return undefined

      const text = typeof ctx.body === 'string'
        ? ctx.body
        : Buffer.isBuffer(ctx.body) ? ctx.body.toString('utf8') : undefined
      if (text === undefined || text.length === 0) return undefined

      let body
      try { body = JSON.parse(text) } catch { return undefined }

      const result = foldBody(body, {
        protocol: ctx.protocol === 'responses' ? 'responses' : undefined,
        foldAtUnits: settings.foldAtUnits,
        overhead: settings.overhead,
        foldCompletedReplay: settings.foldCompletedReplay && replayOrigins.has(originOf(ctx.upstreamUrl)),
        keepRecentUnits: settings.keepRecentUnits,
      })
      if (result.rejected !== undefined) return undefined

      const s = result.stats
      return {
        body: JSON.stringify(result.body),
        reason: `turnfold ${s.beforeUnits}->${s.afterUnits} units, ${s.beforeChars}->${s.afterChars} chars`,
      }
    },
  })
}

export default createEgressTransform()
