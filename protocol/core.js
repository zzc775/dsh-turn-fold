/**
 * DSH core protocol: `GenerateOptions.messages` (`RequestMessage[]`).
 *
 * Roles: system, developer, user, assistant, tool. Content blocks: text,
 * reasoning, image, file, tool-call, tool-addition, tool-removal.
 *
 * Two different projections matter and must not be confused:
 *
 *  - `chars` / `archiveValue` are the **model-visible** view. Provider replay
 *    state is excluded: the model never saw it, and on real sessions it is
 *    several times larger than the conversation itself.
 *  - `payload` is the **original** message, returned untouched when the item is
 *    not folded, so replay and provider-side signatures keep working.
 *
 * Anything the normal form cannot express losslessly — opaque reasoning
 * ciphertext, unknown block types, tool-addition/removal bookkeeping — makes its
 * message `opaque`, so the fold leaves it exactly where it is.
 */

import { foldableItem, protectedItem, wireChars } from '../core/item.js'
import { isArchiveText } from '../core/archive.js'
import { line, flatten } from '../core/render.js'

const BOOKKEEPING = new Set(['tool-addition', 'tool-removal'])

/** Wire cost of one message as the provider receives it. */
const visibleChars = content => wireChars(content)

/** Compact archive rendering: role label plus the readable blocks. */
function render(message) {
  const role = typeof message?.role === 'string' ? message.role : 'user'
  const blocks = Array.isArray(message?.content) ? message.content : []
  const out = []
  for (const block of blocks) {
    if (block?.type === 'tool-call') {
      out.push(line(`assistant tool call ${block.name ?? ''} (${block.id})`.replace('  ', ' '), block.arguments ?? ''))
    } else if (block?.type === 'reasoning') {
      out.push(line('assistant thinking', block.text ?? ''))
    } else {
      out.push(line(role, flatten(block)))
    }
  }
  return out.length === 0 ? line(role, '') : out.join('\n')
}

/** Blocks that cannot be re-expressed as readable archive text. */
function opaqueBlock(block) {
  if (block === null || typeof block !== 'object') return true
  if (BOOKKEEPING.has(block.type)) return true
  if (block.type === 'image' || block.type === 'file') return true
  if (block.type === 'reasoning') return block.redacted === true || block.encrypted === true
  return !['text', 'reasoning', 'tool-call'].includes(block.type)
}

/** The model-visible projection of one message, with transport state removed. */
function visibleMessage(message, content) {
  return { role: message.role, content }
}

/** Convert core messages into normalized items. */
export function normalize(messages) {
  return messages.map(message => {
    const role = typeof message?.role === 'string' ? message.role : 'user'
    const blocks = Array.isArray(message?.content) ? message.content : []
    const chars = visibleChars(visibleMessage(message, message?.content))

    // An archive fragment this plugin produced earlier is already folded.
    if (role === 'user' && blocks.length === 1 && blocks[0]?.type === 'text'
      && isArchiveText(blocks[0].text)) {
      return protectedItem(role, 'archive', chars, message, 'already-archive')
    }

    if (role === 'system' || role === 'developer') {
      return protectedItem(role, 'text', chars, message, 'system-role')
    }
    if (blocks.some(opaqueBlock)) return protectedItem(role, 'opaque', chars, message, 'opaque-block')

    if (role === 'tool') {
      const refs = typeof message?.toolCallId === 'string' ? [message.toolCallId] : []
      if (refs.length === 0) return protectedItem(role, 'tool-result', chars, message, 'result-without-call')
      return foldableItem(role, 'tool-result', refs, chars, message, render(message))
    }
    if (role === 'assistant') {
      const refs = blocks.filter(block => block?.type === 'tool-call' && typeof block.id === 'string')
        .map(block => block.id)
      const kind = blocks.some(block => block?.type === 'reasoning') ? 'reasoning' : 'text'
      // Drop replay state from the archive copy only; `payload` keeps it intact.
      return foldableItem(role, kind, refs, chars, message,
        render(message), Math.max(1, blocks.length), null, true)
    }
    return foldableItem(role, 'text', [], chars, message, render(message),
      Math.max(1, blocks.length))
  })
}

/** Rebuild core messages from normalized items. */
export function denormalize(items) {
  return items.map(item => {
    if (item.kind === 'archive' && typeof item.payload?.archiveText === 'string') {
      return { role: 'user', content: [{ type: 'text', text: item.payload.archiveText }] }
    }
    return item.payload
  })
}
