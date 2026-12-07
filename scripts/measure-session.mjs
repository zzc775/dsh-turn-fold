/**
 * Measure the fold against a real session.
 *
 * Reports the two numbers that decide whether a fold is worth shipping:
 * the model-turn reduction and the byte growth. A fold that reduces turns while
 * growing bytes beyond the configured overhead is refused by the plugin itself,
 * so this script exists to keep that trade-off visible.
 *
 * Usage: node scripts/measure-session.mjs <session.jsonl> [keepRecentUnits]
 */

import { readFileSync } from 'node:fs'

import { replay } from './replay-session.mjs'
import { normalize } from '../protocol/index.js'
import { pinUserEdges } from '../core/pin.js'
import { planFold } from '../core/fold.js'
import { measure } from '../core/units.js'

const source = process.argv[2]
const keep = Number(process.argv[3] ?? '0')
const foldAt = Number(process.argv[4] ?? '60')
if (source === undefined) {
  console.error('usage: node scripts/measure-session.mjs <session.jsonl> [keepRecentUnits] [foldAtUnits]')
  process.exit(2)
}

const messages = replay(readFileSync(source, 'utf8').split('\n'))
const { items, adapter } = normalize('core', messages)
const pinned = pinUserEdges(items)

const before = measure(pinned)
console.log(`messages      ${messages.length}`)
console.log(`units         ${before.units}`)
console.log(`wire chars    ${before.chars}`)
console.log(`foldable      ${before.foldable} / ${before.items}`)

const plan = planFold(pinned, { foldAtUnits: foldAt, keepRecentUnits: keep })
if (!plan.folded) {
  console.log(`\nfold refused: ${plan.reason}`)
  if (plan.pricedChars !== undefined) console.log(`priced chars  ${plan.pricedChars}`)
  process.exit(0)
}

const s = plan.stats
console.log(`\nunits         ${s.beforeUnits} -> ${s.afterUnits}  (${(100 * (1 - s.afterUnits / s.beforeUnits)).toFixed(1)}% fewer)`)
console.log(`wire chars    ${s.beforeChars} -> ${s.afterChars}  (${(100 * s.growth).toFixed(2)}%)`)
console.log(`items         ${s.beforeItems} -> ${s.afterItems}`)
console.log(`archived      ${s.archivedSpans} spans, ${s.archivedItems} items, ${s.archivedUnits} units`)

// Prove the rebuilt request is structurally sound.
const out = adapter.denormalize(plan.items)
const calls = new Set()
const results = new Set()
for (const message of out) {
  for (const block of message.content ?? []) {
    if (block?.type === 'tool-call') calls.add(block.id)
  }
  if (message.role === 'tool' && message.toolCallId !== undefined) results.add(message.toolCallId)
}
const unpaired = [...calls].filter(id => !results.has(id)).length
  + [...results].filter(id => !calls.has(id)).length
console.log(`unpaired      ${unpaired}`)
