/**
 * Indivisible chains.
 *
 * A chain is the smallest span that may be archived without breaking tool
 * pairing or stranding a related item.
 *
 * Two bindings exist, and both must hold before a span may be archived:
 *
 *  - **refs** — a tool call and the result that answers it. A call may live in
 *    its own item (responses wire) or inside an assistant message's content
 *    (core protocol), so an item *opens* a call whenever it carries a ref and is
 *    not itself a result. The pairing must be exactly one-to-one and correctly
 *    ordered; otherwise the whole chain is protected.
 *  - **group** — items that belong to one logical turn but carry no call id
 *    (a responses-wire turn is `reasoning, message, function_call, ...,
 *    function_call_output`). A group is archived entirely or not at all: a
 *    single protected member protects the whole group.
 *
 * Anything unprovable becomes a one-item, non-foldable chain and is left
 * exactly where it was.
 */

const push = (map, key, value) => {
  const rows = map.get(key)
  if (rows === undefined) map.set(key, [value])
  else rows.push(value)
}

/** Whether this item opens a tool call rather than answering one. */
const opensCall = item => item.kind !== 'tool-result' && (item.refs ?? []).length > 0

/** Group membership as inclusive ranges, keyed by group name. */
function groupRanges(items) {
  const ranges = new Map()
  items.forEach((item, index) => {
    if (item.group === null || item.group === undefined) return
    const row = ranges.get(item.group)
    if (row === undefined) ranges.set(item.group, { start: index, end: index, allFoldable: item.foldable })
    else {
      row.end = index
      if (!item.foldable) row.allFoldable = false
    }
  })
  return ranges
}

/**
 * Verify every reference inside `[start, end]`.
 *
 * A call must own the one result that answers it and vice versa; both ends must
 * sit inside the span. Returns a rejection reason or `null`.
 */
function pairingFailure(items, start, end, calls, results) {
  for (let cursor = start; cursor <= end; cursor++) {
    const item = items[cursor]
    if (!item.foldable) return 'protected-in-span'
    for (const ref of item.refs ?? []) {
      const call = calls.get(ref) ?? []
      const result = results.get(ref) ?? []
      if (call.length !== 1 || result.length !== 1) return 'unpaired-call'
      if (call[0] < start || call[0] > end) return 'call-outside-span'
      if (result[0] < start || result[0] > end) return 'result-outside-span'
      if (opensCall(item) && call[0] !== cursor) return 'unpaired-call'
      if (item.kind === 'tool-result' && result[0] !== cursor) return 'unpaired-call'
      if (result[0] <= call[0]) return 'result-before-call'
    }
  }
  return null
}

/** Group normalized items into foldable and protected chains. */
export function chains(items) {
  const calls = new Map()
  const results = new Map()
  items.forEach((item, index) => {
    for (const ref of item.refs ?? []) {
      if (item.kind === 'tool-result') push(results, ref, index)
      else push(calls, ref, index)
    }
  })
  const groups = groupRanges(items)

  const out = []
  const skip = (start, reason) => out.push({ start, end: start, units: 0, foldable: false, reason })

  for (let start = 0; start < items.length;) {
    const head = items[start]
    const range = head.group === null || head.group === undefined ? null : groups.get(head.group)

    // A grouped span is taken whole from its group range.
    if (range !== null) {
      if (range.start !== start) { skip(start, 'group-midpoint'); start++; continue }
      if (!range.allFoldable) { skip(start, 'group-protected'); start++; continue }
      const reason = pairingFailure(items, range.start, range.end, calls, results)
      if (reason !== null) { skip(start, reason); start++; continue }
      out.push({ start: range.start, end: range.end, units: spanUnits(items, range.start, range.end), foldable: true })
      start = range.end + 1
      continue
    }

    if (!head.foldable) { skip(start, head.reason ?? 'protected'); start++; continue }
    if (head.kind === 'tool-result') { skip(start, 'orphan-result'); start++; continue }

    // Ungrouped: grow the span until every call it opens is answered inside.
    let end = start
    let escaped = null
    for (let cursor = start; cursor <= end && escaped === null; cursor++) {
      const item = items[cursor]
      if (!opensCall(item)) continue
      for (const ref of item.refs ?? []) {
        const call = calls.get(ref) ?? []
        const result = results.get(ref) ?? []
        if (call.length !== 1 || call[0] !== cursor || result.length !== 1 || result[0] <= cursor) {
          escaped = 'unpaired-call'
          break
        }
        end = Math.max(end, result[0])
      }
    }
    if (escaped !== null) { skip(start, escaped); start++; continue }

    const reason = pairingFailure(items, start, end, calls, results)
    if (reason !== null) { skip(start, reason); start++; continue }
    out.push({ start, end, units: spanUnits(items, start, end), foldable: true })
    start = end + 1
  }
  return out
}

function spanUnits(items, start, end) {
  let units = 0
  for (let index = start; index <= end; index++) {
    if (items[index].turn) units++
  }
  return units
}
