/**
 * Settings.
 *
 * One snapshot per request: a later configuration change must never alter a
 * request that is already in flight, and the placement decision must be
 * reproducible from the snapshot alone.
 *
 * Two triggers exist, and they answer different questions:
 *
 *  - `foldAtUnits` — fold once the request carries this many model turns. This
 *    is the steady-state trigger: the conversation has grown long enough that
 *    its structure is worth compressing.
 *  - A fold is also forced when the caller explicitly asks for one (the retry
 *    ladder on a turn-limit failure), regardless of the threshold.
 *
 * `providers` is an allow-list. An empty list means "every provider"; a
 * non-empty list restricts folding to the named routes.
 *
 * `keepRecentUnits` is an independent budget, not a fraction of the trigger:
 * "always keep N recent turns, fold whatever is older". When the history does
 * not yet exceed N, nothing is old enough to fold, which is the intended no-op
 * rather than a reason to forbid the setting.
 */

import { normalizeUpstreamOrigins } from './core/origins.js'

export const DEFAULTS = Object.freeze({
  enabled: true,
  /** Provider ids this plugin may fold. Empty means every provider. */
  providers: Object.freeze([]),
  /** `''` lets the policy decide; any explicit value forces that placement. */
  placement: '',
  /** Fold once the request carries this many model turns. */
  foldAtUnits: 60,
  /** Turns kept verbatim at the tail after a fold. */
  keepRecentUnits: 12,
  /** Archive old visible text instead of replaying its encrypted reasoning. */
  foldCompletedReplay: false,
  /** Replay archival is allowed only for these explicitly configured origins. */
  replayUpstreamOrigins: Object.freeze([]),
  /** Allowed payload growth before a fold is refused. */
  overhead: 0.02,
  /** Retry after a turn-limit error, stream placement only. */
  retryOnLimitError: true,
  maxLimitRetries: 2,
  /** Register this plugin in the external compressor's egress pipeline. */
  autoRegister: true,
  diagnostics: true,
})

export const PLACEMENT_CHOICES = Object.freeze(['', 'stream', 'egress', 'off'])

function raw(input, fallback) {
  const current = typeof input?.get === 'function' ? input.get() : input
  return current === undefined || current === null ? fallback : current
}

function integer(input, fallback, min, max) {
  const value = Number.isFinite(input) ? Math.floor(input) : fallback
  return Math.max(min, Math.min(max, value))
}

function decimal(input, fallback, min, max) {
  const value = Number.isFinite(input) ? input : fallback
  return Math.max(min, Math.min(max, value))
}

/** Trimmed, de-duplicated, non-empty provider ids. */
export function providerIds(input) {
  if (!Array.isArray(input)) return []
  return [...new Set(input
    .filter(id => typeof id === 'string')
    .map(id => id.trim())
    .filter(Boolean))]
}

/** Resolve a frozen snapshot of the live configuration. */
export function readSettings(config = {}) {
  const placement = raw(config.placement, DEFAULTS.placement)
  const foldAtUnits = integer(raw(config.foldAtUnits, DEFAULTS.foldAtUnits), DEFAULTS.foldAtUnits, 8, 95)
  const keepRecentUnits = integer(raw(config.keepRecentUnits, DEFAULTS.keepRecentUnits), DEFAULTS.keepRecentUnits, 0, 500)
  const snapshot = {
    enabled: raw(config.enabled, DEFAULTS.enabled) === true,
    providers: Object.freeze(providerIds(raw(config.providers, DEFAULTS.providers))),
    placement: PLACEMENT_CHOICES.includes(placement) ? placement : '',
    foldAtUnits,
    keepRecentUnits,
    foldCompletedReplay: raw(config.foldCompletedReplay, DEFAULTS.foldCompletedReplay) === true,
    replayUpstreamOrigins: Object.freeze(normalizeUpstreamOrigins(raw(config.replayUpstreamOrigins, DEFAULTS.replayUpstreamOrigins))),
    overhead: decimal(raw(config.overhead, DEFAULTS.overhead), DEFAULTS.overhead, 0, 1),
    retryOnLimitError: raw(config.retryOnLimitError, DEFAULTS.retryOnLimitError) === true,
    maxLimitRetries: integer(raw(config.maxLimitRetries, DEFAULTS.maxLimitRetries), DEFAULTS.maxLimitRetries, 0, 5),
    autoRegister: raw(config.autoRegister, DEFAULTS.autoRegister) === true,
    diagnostics: raw(config.diagnostics, DEFAULTS.diagnostics) === true,
  }
  return Object.freeze(snapshot)
}

/** Whether this provider may be folded. An empty list allows all of them. */
export function providerSelected(settings, provider) {
  if (settings?.enabled !== true) return false
  const list = settings.providers ?? []
  if (list.length === 0) return true
  return typeof provider === 'string' && list.includes(provider)
}

/**
 * Whether the request has grown past the fold threshold.
 *
 * Stated in model turns, not message count: the threshold is about how many
 * assistant replies the history contains, which is what the gateway limits.
 */
export function overThreshold(units, settings) {
  const limit = settings?.foldAtUnits
  return Number.isFinite(limit) ? units >= limit : false
}

/**
 * Match the specific turn cap, never a broad 400/auth/billing/context error.
 *
 * A context-window error must NOT trigger this path: re-folding for a window
 * overflow would spend another request without changing the window.
 */
export function isTurnLimitFailure(error) {
  if (error === null || error === undefined) return false
  if (typeof error !== 'object' && typeof error !== 'string') return false
  const text = typeof error === 'string'
    ? error
    : `${error.code ?? ''} ${error.message ?? ''}`
  const lower = text.toLowerCase()
  if (/context_length_exceeded|context window|上下文窗口/.test(lower)) return false
  return /session_turn_limit_exceeded|turn[ _-]+limit[ _-]+exceeded|reached\s+\d+\s+model\s+turns|已回复\s*\d+\s*轮/.test(lower)
}
