/**
 * Responses wire protocol: `body.input[]`.
 *
 * Item kinds this adapter understands:
 *
 *   message (role user / assistant / system / developer)
 *   function_call          { call_id, name, arguments, status? }
 *   custom_tool_call       { call_id, name, input, status? }
 *   function_call_output   { call_id, output }
 *   custom_tool_call_output{ call_id, output }
 *   reasoning              (ciphertext is protected unless explicitly enabled)
 *
 * One assistant turn on this wire is a *sequence*: `reasoning`, `message`,
 * `function_call`…, then the matching `*_output` items. The first generation
 * item spends one model turn, including a reasoning-only or tool-only turn;
 * the remaining items in that sequence spend none. Only the call
 * carries an id, so the whole sequence is bound by `group` — archiving the
 * reasoning of a turn while keeping its call is exactly the shape strict-echo
 * upstreams reject (`reasoning-pair-violated`), and archiving part of a turn
 * would strand the rest.
 *
 * Server references and unknown encrypted items remain opaque.
 * foldCompletedReplay explicitly allows completed reasoning groups to enter
 * an archive of their VISIBLE summary/content. Their old encrypted replay state
 * is then no longer sent as reasoning state. Kept groups retain their original
 * payload, including ciphertext; ciphertext never becomes user-message text.
 */

import { foldableItem, protectedItem, wireChars } from '../core/item.js'
import { isArchiveText } from '../core/archive.js'
import { line, flatten } from '../core/render.js'

const CALL_TYPES = new Map([['function_call', 'function_call_output'], ['custom_tool_call', 'custom_tool_call_output']])
const OUTPUT_TYPES = new Set(CALL_TYPES.values())
const MESSAGE_ROLES = new Set(['user', 'assistant', 'system', 'developer'])

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
// Responses accepts an input message without its optional `type` discriminator.
// Keep its original payload: recognition must not rewrite a kept wire item.
const isMessage = item => isObject(item) && (item.type === 'message'
  || (item.type === undefined && MESSAGE_ROLES.has(item.role)))
const partText = part => typeof part === 'string' ? part
  : typeof part?.text === 'string' ? part.text
    : typeof part?.refusal === 'string' ? part.refusal : ''

/** Wire cost of one item as the provider receives it. */
const visibleChars = item => wireChars(item)

/** Only readable text may replace a known reasoning item's replay state. */
const readableReasoning = value => value === undefined || typeof value === 'string'
  || (Array.isArray(value) && value.every(part => isObject(part)
    && ['summary_text', 'reasoning_text', 'text'].includes(part.type)
    && typeof part.text === 'string'))

const reasoningText = raw => [flatten(raw.summary), flatten(raw.content)].filter(Boolean).join('\n')

/** Compact archive rendering: role label plus the readable content. */
function render(raw) {
  if (isMessage(raw)) {
    const role = typeof raw.role === 'string' ? raw.role : 'user'
    return line(role, flatten(raw.content))
  }
  if (raw.type === 'reasoning') return line('assistant reasoning', reasoningText(raw))
  if (CALL_TYPES.has(raw.type)) {
    const args = raw.type === 'function_call' ? raw.arguments : raw.input
    return line(`assistant tool call ${raw.name ?? ''} (${raw.call_id})`.replace('  ', ' '), typeof args === 'string' ? args : '')
  }
  return line(`tool result (${raw.call_id})`, flatten(raw.output))
}

/** Whether this item belongs to an assistant turn. */
function isAssistantish(item) {
  if (!isObject(item)) return false
  if (item.type === 'reasoning' || CALL_TYPES.has(item.type) || OUTPUT_TYPES.has(item.type)) return true
  return isMessage(item) && item.role === 'assistant'
}

/** Items whose payload is a server-side handle rather than readable content. */
function opaqueReason(item, options) {
  if (!isObject(item)) return 'not-an-object'
  if (item.type === 'reasoning') {
    if (item.redacted === true || item.status === 'in_progress' || item.status === 'incomplete') return 'opaque-reasoning'
    if (typeof item.encrypted_content === 'string') {
      if (options.foldCompletedReplay !== true) return 'opaque-reasoning'
      // Do not silently discard a future visible reasoning payload we cannot
      // render. The setting permits dropping ONLY the known replay ciphertext.
      if (!readableReasoning(item.summary) || !readableReasoning(item.content)) return 'unknown-reasoning'
      if (Object.keys(item).some(key => !['type', 'id', 'status', 'summary', 'content', 'encrypted_content'].includes(key))) {
        return 'unknown-reasoning'
      }
    }
    return null
  }
  if (item.type === 'item_reference' || item.type === 'compaction') return 'server-reference'
  if (typeof item.encrypted_content === 'string') return 'encrypted'
  if (isMessage(item)) {
    if (typeof item.content === 'string') return null
    if (!Array.isArray(item.content)) return 'unknown-content'
    for (const part of item.content) {
      const type = part?.type
      if (type === 'input_image' || type === 'input_file') return 'media'
      if (type !== 'input_text' && type !== 'output_text' && type !== 'text') return 'unknown-part'
    }
    return null
  }
  if (CALL_TYPES.has(item.type)) {
    return typeof item.call_id === 'string' && item.call_id.length > 0 ? null : 'call-without-id'
  }
  if (OUTPUT_TYPES.has(item.type)) {
    if (typeof item.call_id !== 'string' || item.call_id.length === 0) return 'output-without-id'
    if (typeof item.output === 'string') return null
    if (!Array.isArray(item.output)) return 'unknown-output'
    for (const part of item.output) {
      if (part?.type === 'input_image' || part?.type === 'input_file') return 'media'
      if (!['input_text', 'output_text', 'text'].includes(part?.type) || typeof part.text !== 'string') return 'unknown-output'
    }
    return null
  }
  return 'unknown-item'
}

/** Convert `body.input` into normalized items. */
export function normalize(input, options = {}) {
  const items = []
  const callGroups = new Map()
  let group = null
  let turn = -1
  // A turn holds at most one reasoning item and one message. A second of
  // either starts a new turn, which is how consecutive assistant turns appear.
  let hasMessage = false
  let hasReasoning = false
  let hasResults = false

  const openTurn = () => {
    turn += 1
    group = `r${turn}`
    hasMessage = false
    hasReasoning = false
    hasResults = false
  }

  for (const raw of input) {
    let startsTurn = false
    if (raw?.type === 'reasoning') {
      if (group === null || hasReasoning || hasMessage || hasResults) { openTurn(); startsTurn = true }
      hasReasoning = true
    } else if (isMessage(raw) && raw.role === 'assistant') {
      if (group === null || hasMessage || hasResults) { openTurn(); startsTurn = true }
      hasMessage = true
    } else if (CALL_TYPES.has(raw?.type)) {
      if (group === null || hasResults) { openTurn(); startsTurn = true }
    } else if (OUTPUT_TYPES.has(raw?.type)) {
      // Parallel calls share a generation; the next generation after any tool
      // result is a new turn, even when it also contains only tool calls.
      hasResults = true
    } else if (!isAssistantish(raw)) {
      group = null
      hasMessage = false
      hasReasoning = false
      hasResults = false
    }

    const reason = opaqueReason(raw, options)
    if (reason !== null) {
      const owner = isAssistantish(raw) ? group : null
      items.push(protectedItem(raw?.role ?? 'assistant', 'opaque', visibleChars(raw), raw, reason, owner, startsTurn))
      continue
    }

    if (isMessage(raw)) {
      const role = typeof raw.role === 'string' ? raw.role : 'user'
      const chars = visibleChars(raw)
      const flat = Array.isArray(raw.content) ? raw.content.map(partText).join('') : raw.content

      if (role === 'user' && isArchiveText(flat)) {
        // Already folded: an archive fragment is never folded again.
        items.push(protectedItem(role, 'archive', chars, raw, 'already-archive'))
        continue
      }
      if (role === 'system' || role === 'developer') {
        items.push(protectedItem(role, 'text', chars, raw, 'system-role'))
        continue
      }
      if (role === 'assistant') {
        items.push(foldableItem(role, 'text', [], chars, raw, render(raw), 1, group, startsTurn))
        continue
      }
      items.push(foldableItem(role, 'text', [], chars, raw, render(raw), 1, null))
      continue
    }

    if (raw.type === 'reasoning') {
      items.push(foldableItem('assistant', 'reasoning', [], visibleChars(raw), raw, render(raw), 1, group, startsTurn))
      continue
    }

    if (CALL_TYPES.has(raw.type)) {
      callGroups.set(raw.call_id, group)
      items.push(foldableItem('assistant', 'tool-call', [raw.call_id], visibleChars(raw), raw, render(raw), 1, group, startsTurn))
      continue
    }

    // Tool output: join its call's turn, or stand alone as a protected item.
    const owner = callGroups.get(raw.call_id) ?? null
    if (owner === null) {
      items.push(protectedItem('tool', 'tool-result', visibleChars(raw), raw, 'result-without-call'))
      continue
    }
    items.push(foldableItem('tool', 'tool-result', [raw.call_id], visibleChars(raw), raw, render(raw), 1, owner))
  }
  return items
}

/** Rebuild `body.input` from normalized items. */
export function denormalize(items) {
  return items.map(item => {
    if (item.kind === 'archive' && typeof item.payload?.archiveText === 'string') {
      return { type: 'message', role: 'user', content: item.payload.archiveText }
    }
    return item.payload
  })
}
