/**
 * Model-turn accounting.
 *
 * A gateway "turn" (「轮」) is one assistant reply. Tool calls and their
 * results belong to that reply's step, so they spend no turn of their own.
 *
 * Which item *is* the turn is decided by the protocol adapter through the
 * `turn` flag, not inferred here: on the core protocol a tool call is a block
 * inside the assistant message, while on the responses wire it is a separate
 * item that must not be counted twice.
 *
 * `block` mode reproduces the legacy 1.x accounting, where every non-empty
 * assistant content block counted separately; it is kept only so old
 * measurements stay comparable.
 */

export const UNIT_MODES = Object.freeze(['message', 'block'])

/** Cost of a normalized item list in model turns. */
export function unitsOf(items, mode = 'message') {
  let units = 0
  for (const item of items) {
    if (mode === 'block') {
      if (item.role === 'assistant' && item.kind !== 'tool-result') units += Math.max(1, item.blocks)
    } else if (item.turn) units += 1
  }
  return units
}

/** Aggregate counters for one normalized item list. */
export function measure(items, mode = 'message') {
  const out = {
    items: items.length, units: 0, chars: 0,
    assistant: 0, toolCalls: 0, toolResults: 0, opaque: 0, foldable: 0,
  }
  for (const item of items) {
    out.chars += item.chars
    if (item.role === 'assistant') out.assistant++
    if (item.kind === 'tool-call') out.toolCalls++
    if (item.kind === 'tool-result') out.toolResults++
    if (item.kind === 'opaque') out.opaque++
    if (item.foldable) out.foldable++
  }
  out.units = unitsOf(items, mode)
  return out
}
