/**
 * Prefix selection.
 *
 * Walk the chain list from the end, keeping the newest `keepRecentUnits` model
 * turns untouched, and fold everything before that boundary. A chain is taken
 * whole or not at all; the boundary never falls inside a tool pairing.
 */

import { chains } from './chains.js'

/**
 * Choose the spans to archive.
 *
 * @param {readonly import('./item.js').Item[]} items normalized items
 * @param {object} options
 * @param {number} options.keepRecentUnits turns kept verbatim at the tail
 * @returns {{ spans: Array<{start:number,end:number,units:number}>, keptUnits: number, foldableUnits: number }}
 */
export function selectPrefix(items, options = {}) {
  const keep = Math.max(0, Math.floor(options.keepRecentUnits ?? 0))
  const list = chains(items)
  const foldableUnits = list.reduce((sum, chain) => sum + (chain.foldable ? chain.units : 0), 0)

  // Walk backwards accumulating the turns that must survive.
  let kept = 0
  let boundary = items.length
  for (let index = list.length - 1; index >= 0; index--) {
    const chain = list[index]
    if (!chain.foldable) { boundary = chain.start; continue }
    if (kept >= keep) break
    kept += chain.units
    boundary = chain.start
  }

  const spans = []
  for (const chain of list) {
    if (!chain.foldable) continue
    if (chain.start >= boundary) break
    spans.push({ start: chain.start, end: chain.end, units: chain.units })
  }
  return { spans, keptUnits: kept, foldableUnits, boundary }
}
