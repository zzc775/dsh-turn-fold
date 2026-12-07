/**
 * Fold orchestration.
 *
 * Pure: same items and options always produce the same plan. The protocol
 * adapter owns conversion in both directions; this module owns only the
 * decision to fold and the resulting item list.
 *
 * Two entry conditions, both explicit:
 *
 *  - the history carries at least `foldAtUnits` model turns, or
 *  - `force` is set because the caller is retrying after a turn-limit failure.
 *
 * A fold that does not clear the byte guard is refused either way: shrinking
 * the turn count while growing the payload would trade one limit for another.
 *
 * All archived spans share ONE archive stream rather than producing one
 * fragment per span. A per-span fragment would pay the header once per turn,
 * and folding many small turns would then cost more than it saves.
 */

import { measure } from './units.js'
import { selectPrefix } from './select.js'
import { archiveTexts } from './archive.js'
import { priceFold, auxiliaryGuard, placementGuard, DEFAULT_OVERHEAD, archiveMessage } from './guard.js'
import { foldableItem, wireChars } from './item.js'

/** The item that stands in for the whole archive. */
const archiveItem = text => foldableItem('user', 'archive', [], wireChars(archiveMessage(text)),
  { archiveText: text }, text)

/**
 * Plan a fold without touching the caller's data.
 *
 * @param {readonly import('./item.js').Item[]} items
 * @param {object} options
 * @param {number} [options.foldAtUnits] fold once the history reaches this many turns
 * @param {boolean} [options.force] fold regardless of the threshold
 * @param {number} [options.keepRecentUnits] turns kept verbatim at the tail
 * @param {number} [options.overhead]
 * @param {string} [options.purpose]
 * @param {boolean} [options.alreadyFolded]
 * @returns {{ folded: true, items: object[], stats: object } | { folded: false, reason: string }}
 */
export function planFold(items, options = {}) {
  const rejected = auxiliaryGuard(options) ?? placementGuard(options)
  if (rejected !== null) return { folded: false, reason: rejected }

  const before = measure(items)
  if (options.force !== true) {
    const threshold = options.foldAtUnits
    if (!Number.isFinite(threshold)) return { folded: false, reason: 'no-threshold' }
    if (before.units < threshold) {
      return { folded: false, reason: 'below-threshold', before, threshold }
    }
  }

  const { spans } = selectPrefix(items, { keepRecentUnits: options.keepRecentUnits ?? 0 })
  if (spans.length === 0) return { folded: false, reason: 'no-foldable-span', before }

  const overhead = Number.isFinite(options.overhead) ? options.overhead : DEFAULT_OVERHEAD
  const price = priceFold(items, spans, overhead)
  if (price.rejection !== null) {
    return { folded: false, reason: price.rejection, before, pricedChars: price.afterChars }
  }

  const byStart = new Map(spans.map(span => [span.start, span]))
  const renderings = []
  for (const span of spans) {
    for (let cursor = span.start; cursor <= span.end; cursor++) renderings.push(items[cursor].archiveValue)
  }
  const fragments = archiveTexts(renderings).map(archiveItem)

  const out = []
  let placed = false
  for (let index = 0; index < items.length;) {
    const span = byStart.get(index)
    if (span === undefined) { out.push(items[index++]); continue }
    // The whole archive is emitted once, where the first span used to be.
    if (!placed) { out.push(...fragments); placed = true }
    index = span.end + 1
  }

  const after = measure(out)
  return {
    folded: true,
    items: out,
    stats: {
      beforeUnits: before.units, afterUnits: after.units,
      beforeChars: before.chars, afterChars: after.chars,
      beforeItems: before.items, afterItems: after.items,
      archivedSpans: spans.length,
      archivedUnits: spans.reduce((sum, span) => sum + span.units, 0),
      archivedItems: spans.reduce((sum, span) => sum + span.end - span.start + 1, 0),
      archiveFragments: fragments.length,
      growth: before.chars === 0 ? 0 : after.chars / before.chars - 1,
    },
  }
}
