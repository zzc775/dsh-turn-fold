/**
 * Normalized item — the only shape `core/` understands.
 *
 * A protocol adapter converts its wire messages into this shape, and converts
 * the folded shape back. Every field is deliberately minimal so a lossless
 * round-trip is provable: if an adapter cannot express something here, it must
 * mark the item `opaque` instead of dropping the detail.
 *
 * Three separate concerns, deliberately not merged:
 *
 *  - `turn` — this item *is* a model turn. It must be set by the adapter,
 *    because the same `kind` means different things per protocol: on the core
 *    protocol a tool call is a block inside the assistant message (so that
 *    message is the turn), while on the responses wire `function_call` is a
 *    separate item that spends no turn of its own.
 *  - `group` — items that must be archived together. A responses turn is
 *    `reasoning, message, function_call, function_call_output`; only the call
 *    carries an id, so archiving part of it would strand the rest. A protected
 *    item keeps its group, so one opaque member protects the whole group.
 *  - `chars` — the **wire cost** of `archiveValue`, i.e. the exact number of
 *    characters this item contributes to a request. Transport-only state
 *    (provider replay state, signatures) is excluded because the model never
 *    saw it and it is never sent back; on real sessions it is several times
 *    larger than the conversation itself. Measuring the same projection on both
 *    sides of the fold is what makes the byte guard honest.
 *
 * `payload` is the **original** value, returned untouched when the item is not
 * folded, so replay and provider-side signatures keep working.
 *
 * @typedef {object} Item
 * @property {string} role            'system' | 'developer' | 'user' | 'assistant' | 'tool'
 * @property {string} kind            'text' | 'reasoning' | 'tool-call' | 'tool-result' | 'media' | 'opaque' | 'archive'
 * @property {readonly string[]} refs tool-call ids this item is bound to
 * @property {string|null} group      archive-together key, or null
 * @property {boolean} turn           whether this item spends a model turn
 * @property {number} chars           wire cost of the model-visible projection
 * @property {number} blocks          content-block count (block-mode units only)
 * @property {boolean} foldable       whether this item may enter an archive span
 * @property {string} [reason]        why it is not foldable
 * @property {unknown} payload        original value, returned verbatim when kept
 * @property {unknown} [archiveValue] model-visible projection, serialized when folded
 */

/** Wire cost of a JSON-serializable value, in characters. */
export function wireChars(value) {
  if (value === undefined) return 0
  if (typeof value === 'string') return value.length
  try { return JSON.stringify(value).length } catch { return 0 }
}

/** An item that must never be archived, with a diagnostic reason. */
export function protectedItem(role, kind, chars, payload, reason, group = null, turn = false) {
  return Object.freeze({
    role, kind, refs: Object.freeze([]), group, turn, chars, blocks: 1,
    foldable: false, reason, payload,
  })
}

/** A foldable item carrying zero or more tool-call references. */
export function foldableItem(role, kind, refs, chars, payload, archiveValue, blocks = 1, group = null, turn = false) {
  return Object.freeze({
    role, kind, refs: Object.freeze([...refs]), group, turn, chars, blocks,
    foldable: true, payload, archiveValue,
  })
}
