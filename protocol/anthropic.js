/**
 * Anthropic Messages wire protocol: `body.messages[]`.
 *
 * Message shape: `{ role: 'user' | 'assistant', content: string | Part[] }`.
 * Assistant parts may be `text`, `tool_use`, `thinking`, `redacted_thinking`.
 * User parts may be `text`, `tool_result`, `image`, `document`.
 *
 * The wire has only two roles: a tool result is a `tool_result` part inside a
 * *user* message. That makes an assistant turn and the following tool-result
 * user message one logical unit — the call and its result must be archived
 * together or the wire becomes invalid.
 *
 * `redacted_thinking`, `image`, and `document` parts are opaque. A message that
 * mixes readable and opaque parts is opaque as a whole: dropping the opaque part
 * would change what the model is being told it already saw.
 */

import { foldableItem, protectedItem, wireChars } from '../core/item.js'
import { isArchiveText } from '../core/archive.js'
import { line, flatten } from '../core/render.js'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Wire cost of one message as the provider receives it. */
const contentChars = message => wireChars(message)

/** Compact archive rendering: role label plus the readable parts. */
function render(message) {
  const role = typeof message?.role === 'string' ? message.role : 'user'
  const parts = Array.isArray(message?.content) ? message.content : [{ type: 'text', text: message?.content }]
  const out = []
  for (const part of parts) {
    if (part?.type === 'tool_use') {
      out.push(line(`assistant tool call ${part.name ?? ''} (${part.id})`.replace('  ', ' '),
        typeof part.input === 'object' && part.input !== null ? JSON.stringify(part.input) : String(part.input ?? '')))
    } else if (part?.type === 'tool_result') {
      out.push(line(`tool result (${part.tool_use_id})`, flatten(part.content)))
    } else if (part?.type === 'thinking') {
      out.push(line('assistant thinking', part.thinking ?? ''))
    } else {
      out.push(line(role, flatten(part)))
    }
  }
  return out.join('\n')
}

function partText(part) {
  if (typeof part === 'string') return part
  if (typeof part?.text === 'string') return part.text
  if (typeof part?.thinking === 'string') return part.thinking
  if (typeof part?.content === 'string') return part.content
  if (Array.isArray(part?.content)) return part.content.map(partText).join('')
  if (typeof part?.input === 'object' && part.input !== null) return JSON.stringify(part.input)
  return ''
}

/** Parts whose payload cannot be re-expressed as readable archive text. */
function opaquePart(part) {
  if (!isObject(part)) return true
  if (part.type === 'redacted_thinking') return true
  if (part.type === 'image' || part.type === 'document') return true
  if (part.type === 'thinking') return part.signature !== undefined && part.thinking === undefined
  return !['text', 'tool_use', 'tool_result', 'thinking'].includes(part.type)
}

/** Tool-use ids this message opens. */
const callIds = parts => parts.filter(part => part?.type === 'tool_use' && typeof part.id === 'string').map(part => part.id)

/** Tool-use ids this message answers. */
const resultIds = parts => parts.filter(part => part?.type === 'tool_result' && typeof part.tool_use_id === 'string')
  .map(part => part.tool_use_id)

/** Convert `body.messages` into normalized items. */
export function normalize(messages) {
  const items = []
  const callGroups = new Map()
  let group = null
  let turn = -1

  for (const message of messages) {
    const role = typeof message?.role === 'string' ? message.role : 'user'
    const parts = Array.isArray(message?.content)
      ? message.content
      : typeof message?.content === 'string' ? [{ type: 'text', text: message.content }] : []
    const chars = contentChars(message)

    const opens = callIds(parts)
    const answers = resultIds(parts)

    // An assistant message opens a turn; a user message that only carries tool
    // results continues it. Anything else starts a fresh, ungrouped message.
    if (role === 'assistant') { turn += 1; group = `a${turn}` }
    else if (!(answers.length > 0 && opens.length === 0)) group = null

    if (parts.some(opaquePart)) {
      items.push(protectedItem(role, 'opaque', chars, message, 'opaque-part', group))
      continue
    }

    const flat = parts.map(partText).join('')
    if (role === 'user' && parts.length === 1 && parts[0]?.type === 'text' && isArchiveText(flat)) {
      // Already folded: an archive fragment is never folded again.
      items.push(protectedItem(role, 'archive', chars, message, 'already-archive'))
      group = null
      continue
    }
    if (role === 'system') {
      items.push(protectedItem(role, 'text', chars, message, 'system-role'))
      continue
    }

    const refs = [...opens, ...answers]
    for (const id of opens) callGroups.set(id, group)
    const owner = answers.length > 0 && opens.length === 0
      ? (callGroups.get(answers[0]) ?? group)
      : group

    const kind = opens.length > 0 ? 'tool-call'
      : answers.length > 0 ? 'tool-result'
        : parts.some(part => part?.type === 'thinking') ? 'reasoning' : 'text'
    // Only an assistant message spends a model turn; a tool-result user message
    // continues the turn its call opened.
    const spendsTurn = role === 'assistant'
    items.push(foldableItem(role, kind, refs, chars, message, render(message),
      Math.max(1, parts.length), owner, spendsTurn))
  }
  return items
}

/** Rebuild `body.messages` from normalized items. */
export function denormalize(items) {
  return items.map(item => {
    if (item.kind === 'archive' && typeof item.payload?.archiveText === 'string') {
      return { role: 'user', content: item.payload.archiveText }
    }
    return item.payload
  })
}
