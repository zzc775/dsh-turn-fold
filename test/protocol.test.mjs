import { test } from 'node:test'
import assert from 'node:assert/strict'

import { normalize, denormalize, adapterFor, PROTOCOLS } from '../protocol/index.js'
import { pinUserEdges } from '../core/pin.js'
import { planFold } from '../core/fold.js'
import { measure } from '../core/units.js'
import { chains } from '../core/chains.js'

/** Round-trip a wire value through normalize → denormalize. */
function roundTrip(protocol, value) {
  const { items, adapter } = normalize(protocol, value)
  return denormalize(adapter, pinUserEdges(items))
}

test('every declared protocol has an adapter', () => {
  for (const protocol of PROTOCOLS) assert.ok(adapterFor(protocol), `${protocol} missing`)
})

test('an unknown protocol has no adapter', () => {
  assert.equal(adapterFor('nope'), null)
  assert.equal(normalize('nope', []), null)
})

// ── core ──────────────────────────────────────────────────────────────────

const coreMessages = [
  { role: 'system', content: [{ type: 'text', text: 'sys' }], source: { kind: 'system-prompt' }, id: 's' },
  { role: 'user', content: [{ type: 'text', text: 'task' }], source: { kind: 'user' }, id: 'u1' },
  { role: 'assistant', content: [{ type: 'text', text: 'hi' }], source: { kind: 'model', provider: 'p', model: 'm', replayState: { big: 'x'.repeat(500) } }, id: 'a1' },
  { role: 'tool', content: [{ type: 'text', text: 'res' }], source: { kind: 'tool', callId: 'c1' }, toolCallId: 'c1', id: 't1' },
]

test('core round-trips without modification', () => {
  assert.deepEqual(roundTrip('core', coreMessages), coreMessages)
})

test('core marks system messages protected', () => {
  const { items } = normalize('core', coreMessages)
  assert.equal(items[0].foldable, false)
  assert.equal(items[0].reason, 'system-role')
})

test('core excludes replay state from the archived projection', () => {
  const { items } = normalize('core', coreMessages)
  const assistant = items[2]
  assert.equal(assistant.foldable, true)
  assert.equal(typeof assistant.archiveValue, 'string')
  assert.equal(assistant.archiveValue.includes('replayState'), false)
  assert.ok(assistant.payload.source.replayState, 'payload keeps the original')
})

// ── responses ─────────────────────────────────────────────────────────────

const responsesInput = [
  { type: 'message', role: 'user', content: 'task' },
  { type: 'reasoning', id: 'rs1', summary: [] },
  { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] },
  { type: 'function_call', call_id: 'c1', name: 'f', arguments: '{}' },
  { type: 'function_call_output', call_id: 'c1', output: 'done' },
  { type: 'message', role: 'user', content: 'next' },
]

test('responses round-trips without modification', () => {
  assert.deepEqual(roundTrip('responses', responsesInput), responsesInput)
})

test('responses groups one assistant turn into one chain', () => {
  const { items } = normalize('responses', responsesInput)
  const groups = new Set(items.filter(i => i.group !== null).map(i => i.group))
  assert.equal(groups.size, 1, 'reasoning, message, call and output share one turn')
  assert.equal(measure(items).units, 1, 'the sequence spends exactly one model turn')
})

test('responses counts tool-only turns and separates generations after tool results', () => {
  const input = [
    { type: 'message', role: 'user', content: 'task' },
    { type: 'function_call', call_id: 'c1', name: 'f', arguments: '{}' },
    { type: 'function_call', call_id: 'c2', name: 'f', arguments: '{}' },
    { type: 'function_call_output', call_id: 'c2', output: 'second result' },
    { type: 'function_call_output', call_id: 'c1', output: 'first result' },
    { type: 'custom_tool_call', call_id: 'c3', name: 'run', input: 'next action' },
    { type: 'custom_tool_call_output', call_id: 'c3', output: 'third result' },
  ]
  const { items } = normalize('responses', input)
  assert.equal(measure(items).units, 2)
  assert.deepEqual(items.map(item => item.turn), [false, true, false, false, false, true, false])
  assert.equal(items[1].group, items[4].group)
  assert.notEqual(items[1].group, items[5].group)
  assert.equal(items[5].group, items[6].group)
  assert.deepEqual(chains(items).filter(chain => chain.foldable).map(chain => chain.units), [0, 1, 1])
  assert.deepEqual(roundTrip('responses', input), input)
})

test('responses reasoning-only turns count without double-counting following messages or calls', () => {
  const input = [
    { type: 'reasoning', summary: [{ type: 'summary_text', text: 'first thought' }] },
    { type: 'reasoning', summary: [{ type: 'summary_text', text: 'second thought' }] },
    { type: 'message', role: 'assistant', content: 'working' },
    { type: 'function_call', call_id: 'c1', name: 'f', arguments: '{}' },
    { type: 'function_call_output', call_id: 'c1', output: 'done' },
    { type: 'message', role: 'assistant', content: 'finished' },
  ]
  const { items } = normalize('responses', input)
  assert.equal(measure(items).units, 3)
  assert.deepEqual(items.map(item => item.turn), [true, true, false, false, false, true])
  assert.equal(items[1].group, items[4].group)
  assert.notEqual(items[4].group, items[5].group)
  assert.deepEqual(roundTrip('responses', input), input)
})

test('responses recognises messages without type and keeps their payloads untouched', () => {
  const input = [
    { role: 'system', content: 'system' },
    { role: 'user', content: 'task' },
    { role: 'assistant', content: [{ type: 'output_text', text: 'first' }] },
    { role: 'assistant', content: 'second' },
    { role: 'user', content: 'latest' },
  ]
  const { items } = normalize('responses', input)
  assert.equal(measure(items).units, 2)
  assert.equal(items[0].reason, 'system-role')
  assert.equal(items[2].foldable, true)
  assert.equal(items[2].archiveValue, 'assistant: first')
  assert.equal(items[2].payload, input[2])
  assert.deepEqual(roundTrip('responses', input), input)
})

test('responses counts encrypted reasoning while protecting its entire tool turn', () => {
  const input = [
    { type: 'reasoning', encrypted_content: 'opaque-ciphertext', summary: [] },
    { type: 'message', role: 'assistant', content: 'protected answer' },
    { type: 'function_call', call_id: 'c1', name: 'f', arguments: '{}' },
    { type: 'function_call_output', call_id: 'c1', output: 'done' },
    { type: 'reasoning', encrypted_content: 'another-ciphertext', summary: [] },
  ]
  const { items } = normalize('responses', input)
  assert.equal(measure(items).units, 2)
  assert.equal(items[0].turn, true)
  assert.equal(items[0].foldable, false)
  assert.equal(items[0].payload, input[0])
  assert.ok(chains(items).every(chain => chain.foldable === false))
  const plan = planFold(items, { force: true, keepRecentUnits: 0 })
  assert.equal(plan.folded, false)
  assert.equal(plan.reason, 'no-foldable-span')
  assert.deepEqual(roundTrip('responses', input), input)
})

test('responses leaves unmatched tool results protected instead of adopting the current turn', () => {
  const input = [
    { type: 'message', role: 'assistant', content: 'working' },
    { type: 'function_call_output', call_id: 'missing', output: 'orphan result' },
  ]
  const { items } = normalize('responses', input)
  assert.equal(items[1].foldable, false)
  assert.equal(items[1].reason, 'result-without-call')
  assert.equal(items[1].group, null)
  assert.equal(measure(items).units, 1)
})

test('responses protects encrypted reasoning', () => {
  const input = [
    { type: 'message', role: 'user', content: 'task' },
    { type: 'reasoning', encrypted_content: 'ciphertext' },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] },
  ]
  const { items } = normalize('responses', input)
  assert.equal(items[1].foldable, false)
  assert.equal(items[1].reason, 'opaque-reasoning')
})

test('responses protects server-side references', () => {
  const input = [
    { type: 'message', role: 'user', content: 'task' },
    { type: 'item_reference', id: 'x' },
    { type: 'compaction', id: 'y' },
  ]
  const { items } = normalize('responses', input)
  assert.equal(items[1].foldable, false)
  assert.equal(items[2].foldable, false)
})

test('responses protects media parts', () => {
  const input = [{ type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:x' }] }]
  const { items } = normalize('responses', input)
  assert.equal(items[0].foldable, false)
  assert.equal(items[0].reason, 'media')
})

// ── anthropic ─────────────────────────────────────────────────────────────

const anthropicMessages = [
  { role: 'user', content: 'task' },
  { role: 'assistant', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 'c1', name: 'f', input: {} }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'done' }] },
  { role: 'user', content: 'next' },
]

test('anthropic round-trips without modification', () => {
  assert.deepEqual(roundTrip('anthropic', anthropicMessages), anthropicMessages)
})

test('anthropic protects redacted thinking', () => {
  const input = [{ role: 'assistant', content: [{ type: 'redacted_thinking', data: 'x' }] }]
  const { items } = normalize('anthropic', input)
  assert.equal(items[0].foldable, false)
})

test('anthropic protects images', () => {
  const input = [{ role: 'user', content: [{ type: 'image', source: { data: 'x' } }] }]
  const { items } = normalize('anthropic', input)
  assert.equal(items[0].foldable, false)
})

test('anthropic binds a tool result to its call turn', () => {
  const { items } = normalize('anthropic', anthropicMessages)
  const call = items.find(i => i.kind === 'tool-call')
  const result = items.find(i => i.kind === 'tool-result')
  assert.equal(call.group, result.group)
})

// ── folding end to end ────────────────────────────────────────────────────

test('folding a responses body preserves user edges and tool pairing', () => {
  const input = [
    { type: 'message', role: 'user', content: 'task' },
    ...Array.from({ length: 6 }, (_, i) => ([
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `answer ${i} ${'x'.repeat(4000)}` }] },
      { type: 'function_call', call_id: `c${i}`, name: 'f', arguments: '{}' },
      { type: 'function_call_output', call_id: `c${i}`, output: 'ok' },
    ])).flat(),
    { type: 'message', role: 'user', content: 'latest instruction' },
  ]
  const { items, adapter } = normalize('responses', input)
  const plan = planFold(pinUserEdges(items), { foldAtUnits: 6, keepRecentUnits: 1 })
  assert.equal(plan.folded, true)
  assert.ok(plan.stats.afterUnits < plan.stats.beforeUnits)

  const out = denormalize(adapter, plan.items)
  const texts = out.filter(i => i.type === 'message').map(i => typeof i.content === 'string' ? i.content : JSON.stringify(i.content))
  assert.ok(texts.includes('task'), 'first user message survives')
  assert.ok(texts.includes('latest instruction'), 'last user message survives')

  // Every surviving call must still have its output, and vice versa.
  const calls = out.filter(i => i.type === 'function_call').map(i => i.call_id)
  const outputs = out.filter(i => i.type === 'function_call_output').map(i => i.call_id)
  assert.deepEqual(calls.sort(), outputs.sort())
})

test('folding an anthropic body keeps every tool_result paired', () => {
  const input = [
    { role: 'user', content: 'task' },
    ...Array.from({ length: 6 }, (_, i) => ([
      { role: 'assistant', content: [{ type: 'text', text: `a${i} ${'y'.repeat(4000)}` }, { type: 'tool_use', id: `c${i}`, name: 'f', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: `c${i}`, content: 'ok' }] },
    ])).flat(),
    { role: 'user', content: 'latest instruction' },
  ]
  const { items, adapter } = normalize('anthropic', input)
  const plan = planFold(pinUserEdges(items), { foldAtUnits: 6, keepRecentUnits: 1 })
  assert.equal(plan.folded, true)

  const out = denormalize(adapter, plan.items)
  const uses = new Set()
  const results = new Set()
  for (const message of out) {
    if (!Array.isArray(message.content)) continue
    for (const part of message.content) {
      if (part.type === 'tool_use') uses.add(part.id)
      if (part.type === 'tool_result') results.add(part.tool_use_id)
    }
  }
  assert.deepEqual([...uses].sort(), [...results].sort())
})

test('folded output is idempotent: a second pass changes nothing', () => {
  const input = [
    { type: 'message', role: 'user', content: 'task' },
    ...Array.from({ length: 8 }, (_, i) => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `a${i} ${'z'.repeat(4000)}` }] })),
    { type: 'message', role: 'user', content: 'latest' },
  ]
  const first = normalize('responses', input)
  const plan = planFold(pinUserEdges(first.items), { foldAtUnits: 6, keepRecentUnits: 1 })
  assert.equal(plan.folded, true)
  const folded = denormalize(first.adapter, plan.items)

  const second = normalize('responses', folded)
  const again = planFold(pinUserEdges(second.items), { foldAtUnits: 6, keepRecentUnits: 1 })
  // Archive fragments are already folded, so nothing foldable remains.
  assert.equal(again.folded, false)
})

test('short messages still fold because the header is paid once', () => {
  const input = [
    { type: 'message', role: 'user', content: 'task' },
    ...Array.from({ length: 6 }, (_, i) => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `a${i}` }] })),
    { type: 'message', role: 'user', content: 'latest' },
  ]
  const { items } = normalize('responses', input)
  const plan = planFold(pinUserEdges(items), { foldAtUnits: 6, keepRecentUnits: 1 })
  assert.equal(plan.folded, true)
  assert.ok(plan.stats.growth < 0, 'one shared archive stream must not grow a short history')
})
