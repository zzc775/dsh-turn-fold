/**
 * Guards.
 *
 * Each guard answers one question and returns a rejection reason or `null`.
 * A single rejection anywhere abandons the whole fold: the caller forwards the
 * original request untouched. There is no partial application and no repair.
 *
 * The byte guard compares **wire cost on both sides**, never content length
 * against content length: the original side is what the provider receives today
 * (`item.chars`, the JSON cost of the model-visible projection), the folded side
 * is what it would receive instead (the JSON cost of the archive messages). Any
 * other comparison flatters or punishes the fold for reasons unrelated to the
 * request that will actually be sent.
 */

import { archiveTexts } from './archive.js'
import { wireChars } from './item.js'

export const DEFAULT_OVERHEAD = 0.02

/** Auxiliary calls must never be folded — they build summaries. */
export function auxiliaryGuard(options = {}) {
  return options.purpose === 'compaction' ? 'auxiliary-compaction' : null
}

/** A request folded by the other placement must not be folded twice. */
export function placementGuard(options = {}) {
  return options.alreadyFolded === true ? 'already-folded' : null
}

/** Refuse a fold that grows the payload beyond the allowed overhead. */
export function byteGuard(beforeChars, afterChars, overhead = DEFAULT_OVERHEAD) {
  return afterChars > beforeChars * (1 + overhead) ? 'byte-growth' : null
}

/** The archive message an item would become, priced as it will be sent. */
export const archiveMessage = text => ({ type: 'message', role: 'user', content: text })

/**
 * Price a candidate fold without building it.
 *
 * Spans share one archive stream, so the header cost is paid once — the same
 * shape `planFold` produces. Pricing each span separately would charge a header
 * per span and refuse folds that would in fact shrink the payload.
 *
 * @param {readonly import('./item.js').Item[]} items
 * @param {readonly Array<{start:number,end:number}>} spans
 * @param {number} overhead
 */
export function priceFold(items, spans, overhead = DEFAULT_OVERHEAD) {
  let beforeChars = 0
  for (const item of items) beforeChars += item.chars

  const renderings = []
  let removed = 0
  for (const span of spans) {
    for (let index = span.start; index <= span.end; index++) {
      renderings.push(items[index].archiveValue)
      removed += items[index].chars
    }
  }

  let added = 0
  for (const text of archiveTexts(renderings)) added += wireChars(archiveMessage(text))
  const afterChars = beforeChars + added - removed
  return { beforeChars, afterChars, rejection: byteGuard(beforeChars, afterChars, overhead) }
}
