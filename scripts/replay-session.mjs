/**
 * Replay a real session log into a request-shaped message list.
 *
 * Reads a DSH `session.jsonl`, replays the events that contribute model-visible
 * messages, and writes the derived history as JSON so the fold can be measured
 * against real data instead of fixtures.
 *
 * Usage: node scripts/replay-session.mjs <session.jsonl> [out.json]
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const MAX_RESULT_CHARS = Number(process.env.MAX_RESULT_CHARS ?? '0')

/**
 * Rebuild the model-visible history the way the agent loop derives it.
 *
 * Event payloads are not uniform: most carry the message under `data.message`,
 * while `user/message` carries the message fields at `data` root. Both shapes
 * are handled here so the replay matches what the model actually receives.
 */
export function replay(lines) {
  const messages = []
  for (const line of lines) {
    if (line.trim().length === 0) continue
    let event
    try { event = JSON.parse(line) } catch { continue }

    switch (event.type) {
      case 'system/message':
      case 'developer/message':
      case 'assistant/message':
        if (event.data?.message !== undefined) messages.push(event.data.message)
        break
      case 'user/message':
        if (event.data?.role !== undefined) messages.push(event.data)
        else if (event.data?.message !== undefined) messages.push(event.data.message)
        break
      case 'tool/result': {
        const message = event.data?.message
        if (message === undefined) break
        if (MAX_RESULT_CHARS > 0 && Array.isArray(message.content)) {
          messages.push({
            ...message,
            content: message.content.map(block => block?.type === 'text' && block.text.length > MAX_RESULT_CHARS
              ? { type: 'text', text: block.text.slice(0, MAX_RESULT_CHARS) }
              : block),
          })
        } else {
          messages.push(message)
        }
        break
      }
      default:
        break
    }
  }
  return messages
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const source = process.argv[2]
  const target = process.argv[3]
  if (source === undefined) {
    console.error('usage: node scripts/replay-session.mjs <session.jsonl> [out.json]')
    process.exit(2)
  }
  const messages = replay(readFileSync(source, 'utf8').split('\n'))
  if (target === undefined) {
    console.log(JSON.stringify({ messages: messages.length }, null, 2))
  } else {
    writeFileSync(target, JSON.stringify(messages), 'utf8')
    console.log(`wrote ${messages.length} messages to ${target}`)
  }
}
