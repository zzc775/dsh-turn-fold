/**
 * Stream placement — the DSH `llm/stream` waterfall.
 *
 * Used when no external compressor is live. The fold happens on the assembled
 * `GenerateOptions.messages`, which is what the provider adapter will encode.
 *
 * Two differences from the egress placement matter:
 *
 *  1. This position sits *before* an external compressor would see the request.
 *     That is why `policy.js` refuses to use it while bili is live.
 *  2. A turn-limit failure arrives here as a real response, so the fold can
 *     deepen and retry — a capability the egress hook does not have.
 *
 * A loop-built request is deep-frozen, so the folded history is passed through a
 * fresh options object rather than mutating the original.
 */

import { normalize, denormalize } from '../protocol/index.js'
import { pinUserEdges } from '../core/pin.js'
import { measure } from '../core/units.js'
import { planFold } from '../core/fold.js'
import { isTurnLimitFailure, overThreshold } from '../settings.js'

/** Marks the options object this plugin produced, so it is never folded twice. */
export const APPLIED = Symbol.for('dsh.turn-fold.applied.v2')

/**
 * Count model turns in a raw core message list, without normalizing it.
 *
 * @returns {number} assistant replies
 */
export function countTurns(messages) {
  let units = 0
  if (!Array.isArray(messages)) return units
  for (const message of messages) if (message?.role === 'assistant') units++
  return units
}

/**
 * Fold one request's messages.
 *
 * @returns {{ messages: object[], stats: object } | { rejected: string, units?: number }}
 */
export function foldMessages(messages, options = {}) {
  if (!Array.isArray(messages) || messages.length === 0) return { rejected: 'no-messages' }
  const parsed = normalize('core', messages)
  if (parsed === null) return { rejected: 'unsupported-protocol' }

  const plan = planFold(pinUserEdges(parsed.items), {
    foldAtUnits: options.foldAtUnits,
    force: options.force,
    keepRecentUnits: options.keepRecentUnits ?? 0,
    overhead: options.overhead,
    purpose: options.purpose,
    alreadyFolded: options.alreadyFolded,
  })
  if (!plan.folded) {
    return { rejected: plan.reason, units: plan.before?.units ?? countTurns(messages) }
  }
  return { messages: denormalize(parsed.adapter, plan.items), stats: plan.stats }
}

/**
 * Wrap a stream so the request is folded before it is dispatched, and a
 * turn-limit failure deepens the fold and retries.
 *
 * The retry ladder exists only here: each attempt is derived from the ORIGINAL
 * messages, so an archive fragment is never wrapped in another archive.
 */
export async function* guardStream(host, settings, options, next, record) {
  options.signal?.throwIfAborted()
  const original = options.messages ?? []
  const units = countTurns(original)

  // The steady-state path: fold only once the history is long enough.
  const first = overThreshold(units, settings)
    ? foldMessages(original, {
      foldAtUnits: settings.foldAtUnits,
      keepRecentUnits: settings.keepRecentUnits,
      overhead: settings.overhead,
      purpose: options.purpose,
    })
    : { rejected: 'below-threshold' }

  let plan = first.rejected === undefined ? first.messages : null
  let lastUnits = plan === null ? units : first.stats.afterUnits
  record?.('requests', { beforeUnits: units, afterUnits: lastUnits, folded: plan !== null })
  if (plan !== null) {
    record?.('folds', { trigger: 'threshold', beforeUnits: first.stats.beforeUnits, afterUnits: lastUnits })
  }

  let attempts = 0
  while (true) {
    options.signal?.throwIfAborted()
    let visible = false
    let terminal
    let thrown
    const buffered = []

    try {
      const stream = plan === null
        ? next()
        : host.llm.stream({ ...options, messages: plan, [APPLIED]: true })
      for await (const chunk of stream) {
        if (chunk?.type === 'finish') { terminal = chunk; continue }
        if (chunk?.type === 'usage' && !visible) { buffered.push(chunk); continue }
        // Unknown chunk kinds are visible by default: duplication is unsafe.
        visible = true
        for (const usage of buffered) yield usage
        buffered.length = 0
        yield chunk
      }
    } catch (error) {
      thrown = error
    }
    options.signal?.throwIfAborted()

    const failure = thrown ?? (terminal?.reason?.kind === 'error' ? terminal.reason.failure : undefined)
    const limit = isTurnLimitFailure(failure)
    if (limit) record?.('limitErrors', { trigger: 'turn-limit', attempt: attempts, afterUnits: lastUnits })

    // A retry is only useful before the model has said anything: re-folding
    // after a partial response would duplicate visible output.
    if (limit && !visible && settings.retryOnLimitError && attempts < settings.maxLimitRetries) {
      const lastRetry = attempts + 1 === settings.maxLimitRetries
      const target = lastRetry ? 0 : Math.max(0, Math.floor(lastUnits / 2))
      const deeper = foldMessages(original, {
        force: true,
        keepRecentUnits: target,
        overhead: settings.overhead,
        purpose: options.purpose,
      })
      if (deeper.rejected === undefined && deeper.stats.afterUnits < lastUnits) {
        attempts++
        plan = deeper.messages
        lastUnits = deeper.stats.afterUnits
        record?.('retries', { trigger: 'turn-limit', attempt: attempts, beforeUnits: deeper.stats.beforeUnits, afterUnits: lastUnits })
        record?.('folds', { trigger: 'turn-limit', attempt: attempts, beforeUnits: deeper.stats.beforeUnits, afterUnits: lastUnits })
        continue
      }
    }

    if (failure) {
      record?.('failed', {
        trigger: limit ? 'turn-limit' : 'other-error',
        attempt: attempts, afterUnits: lastUnits, outcome: visible ? 'partial-error' : 'error',
      })
    } else if (attempts > 0 && terminal && terminal.reason?.kind !== 'aborted') {
      record?.('recoveries', { attempt: attempts, afterUnits: lastUnits, outcome: 'recovered' })
    }

    for (const usage of buffered) yield usage
    if (thrown) throw thrown
    if (terminal) yield terminal
    return
  }
}

/** Exposed for tests: the unit count a plan was measured against. */
export { measure }
