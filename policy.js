/**
 * Placement policy — the single decision point.
 *
 * bili disables the internal `compaction-basic` at load time, so the two
 * compressors are never actually live at once. The job here is not to reconcile
 * them but to recognise which one is live and put the fold at that path's
 * **end**:
 *
 *   bili live        -> `egress`   (fold after bili's session processing)
 *   internal only    -> `stream`   (fold in the llm/stream waterfall)
 *   neither          -> `stream`
 *   user disabled    -> `off`
 *
 * Folding at the start of the pipeline is what broke v1: it rewrote the history
 * bili keys its anchors on, so every block lost its anchor and the whole
 * conversation re-entered the wire unfolded.
 */

export const PLACEMENTS = Object.freeze(['stream', 'egress', 'off'])

/**
 * Choose the placement for one request.
 *
 * @param {object} settings resolved settings
 * @param {{internal:boolean,bili:boolean,biliRuntime:boolean,biliRegistered:boolean}} compressors
 * @param {string} [provider] route this request targets
 * @returns {{placement:'stream'|'egress'|'off', reason:string}}
 */
export function choosePlacement(settings, compressors, provider) {
  if (settings?.enabled !== true) return { placement: 'off', reason: 'disabled' }

  const forced = settings.placement
  if (forced === 'stream' || forced === 'egress' || forced === 'off') {
    // An explicit choice is honoured, but never at the cost of correctness:
    // folding in the stream while bili is live is exactly the v1 failure.
    if (forced === 'stream' && compressors.bili) return { placement: 'egress', reason: 'forced-stream-overridden' }
    return { placement: forced, reason: 'forced' }
  }

  if (compressors.bili) return { placement: 'egress', reason: 'external-compressor' }
  return { placement: 'stream', reason: compressors.internal ? 'internal-compressor' : 'no-compressor' }
}

/** Whether the chosen placement is the one this caller implements. */
export function appliesTo(placement, mine) {
  return placement === mine
}
