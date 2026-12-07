import { test } from 'node:test'
import assert from 'node:assert/strict'

import { foldBody, protocolOf, createEgressTransform, EGRESS_ID } from '../placement/egress.js'

const big = n => 'x'.repeat(n)

/** A responses body with `n` assistant turns plus a trailing instruction. */
function responsesBody(n, size = 4000) {
  return {
    model: 'm',
    input: [
      { type: 'message', role: 'user', content: 'task' },
      ...Array.from({ length: n }, (_, i) => ([
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `answer ${i} ${big(size)}` }] },
        { type: 'function_call', call_id: `c${i}`, name: 'f', arguments: '{}' },
        { type: 'function_call_output', call_id: `c${i}`, output: 'ok' },
      ])).flat(),
      { type: 'message', role: 'user', content: 'latest instruction' },
    ],
  }
}

function anthropicBody(n, size = 4000) {
  return {
    model: 'm',
    messages: [
      { role: 'user', content: 'task' },
      ...Array.from({ length: n }, (_, i) => ([
        { role: 'assistant', content: [{ type: 'text', text: `a${i} ${big(size)}` }, { type: 'tool_use', id: `c${i}`, name: 'f', input: {} }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: `c${i}`, content: 'ok' }] },
      ])).flat(),
      { role: 'user', content: 'latest instruction' },
    ],
  }
}

// ── protocol sniffing ─────────────────────────────────────────────────────

test('a responses body is recognised by its input array', () => {
  assert.equal(protocolOf({ input: [] }), 'responses')
})

test('an anthropic body is recognised by its messages array', () => {
  assert.equal(protocolOf({ messages: [] }), 'anthropic')
})

test('an unrecognised body reports no protocol', () => {
  assert.equal(protocolOf({}), null)
  assert.equal(protocolOf(null), null)
  assert.equal(protocolOf([]), null)
  assert.equal(protocolOf({ prompt: 'x' }), null)
})

// ── folding ───────────────────────────────────────────────────────────────

test('folding reduces turns without growing the body', () => {
  const body = responsesBody(8)
  const before = JSON.stringify(body).length
  const result = foldBody(body, { foldAtUnits: 8 })
  assert.equal(result.rejected, undefined, `unexpected rejection: ${result.rejected}`)
  assert.ok(result.stats.afterUnits < result.stats.beforeUnits)
  assert.ok(JSON.stringify(result.body).length <= before * 1.02)
})

test('the egress fold recognises 106 tool-only turns and preserves archive text', () => {
  const body = { input: [
    { role: 'user', content: 'task' },
    ...Array.from({ length: 106 }, (_, i) => ([
      { type: 'function_call', call_id: `c${i}`, name: 'f', arguments: String(i) },
      { type: 'function_call_output', call_id: `c${i}`, output: `result-${i}` },
    ])).flat(),
    { role: 'user', content: 'latest' },
  ] }
  const snapshot = JSON.stringify(body)
  const result = foldBody(body, { foldAtUnits: 60 })
  assert.equal(result.rejected, undefined)
  assert.equal(result.stats.beforeUnits, 106)
  assert.equal(result.stats.afterUnits, 0)
  assert.equal(result.body.input.filter(item => item.type === 'function_call').length, 0)
  assert.equal(result.body.input.filter(item => item.type === 'function_call_output').length, 0)
  const archive = result.body.input.find(item => item.type === 'message' && item.role === 'user')
  assert.match(archive.content, /result-0/)
  assert.match(archive.content, /result-105/)
  assert.equal(JSON.stringify(body), snapshot)
  assert.deepEqual(result.body.input[0], body.input[0])
  assert.deepEqual(result.body.input.at(-1), body.input.at(-1))
})

test('reasoning-only generations reach the egress threshold', () => {
  const body = { input: [
    { type: 'message', role: 'user', content: 'task' },
    ...Array.from({ length: 8 }, (_, i) => ({
      type: 'reasoning', summary: [{ type: 'summary_text', text: `thought-${i} ${big(400)}` }],
    })),
    { type: 'message', role: 'user', content: 'latest' },
  ] }
  const result = foldBody(body, { foldAtUnits: 8 })
  assert.equal(result.rejected, undefined)
  assert.equal(result.stats.beforeUnits, 8)
  assert.equal(result.stats.afterUnits, 0)
  assert.match(result.body.input[1].content, /thought-7/)
})

test('assistant messages with omitted type fold at the egress threshold', () => {
  const body = { input: [
    { role: 'user', content: 'task' },
    ...Array.from({ length: 8 }, (_, i) => ({ role: 'assistant', content: `answer-${i} ${big(400)}` })),
    { role: 'user', content: 'latest' },
  ] }
  const result = foldBody(body, { foldAtUnits: 8 })
  assert.equal(result.rejected, undefined)
  assert.equal(result.stats.beforeUnits, 8)
  assert.equal(result.stats.afterUnits, 0)
  assert.match(result.body.input[1].content, /answer-7/)
})

test('encrypted reasoning remains on the wire and is included in remaining turn counts', () => {
  const opaque = { type: 'reasoning', summary: [], encrypted_content: 'keep-this-ciphertext' }
  const body = { input: [
    { type: 'message', role: 'user', content: 'task' },
    ...Array.from({ length: 8 }, (_, i) => ({ type: 'message', role: 'assistant', content: `answer-${i} ${big(400)}` })),
    opaque,
    { type: 'function_call', call_id: 'protected-call', name: 'f', arguments: '{}' },
    { type: 'function_call_output', call_id: 'protected-call', output: 'protected-result' },
    { type: 'message', role: 'user', content: 'latest' },
  ] }
  const result = foldBody(body, { foldAtUnits: 8 })
  assert.equal(result.rejected, undefined)
  assert.equal(result.stats.beforeUnits, 9)
  assert.equal(result.stats.afterUnits, 1)
  assert.equal(result.body.input.find(item => item.encrypted_content), opaque)
  assert.ok(result.body.input.some(item => item.type === 'function_call' && item.call_id === 'protected-call'))
  assert.ok(result.body.input.some(item => item.type === 'function_call_output' && item.call_id === 'protected-call'))
})

test('folding never mutates the input body', () => {
  const body = responsesBody(8)
  const snapshot = JSON.stringify(body)
  foldBody(body, { foldAtUnits: 8 })
  assert.equal(JSON.stringify(body), snapshot)
})

test('the first and last user messages survive a fold', () => {
  const result = foldBody(responsesBody(8), { foldAtUnits: 8 })
  const texts = result.body.input
    .filter(item => item.type === 'message' && item.role === 'user')
    .map(item => typeof item.content === 'string' ? item.content : JSON.stringify(item.content))
  assert.ok(texts.includes('task'))
  assert.ok(texts.includes('latest instruction'))
})

test('every surviving call keeps its output', () => {
  const result = foldBody(responsesBody(8), { foldAtUnits: 8 })
  const calls = result.body.input.filter(i => i.type === 'function_call').map(i => i.call_id).sort()
  const outputs = result.body.input.filter(i => i.type === 'function_call_output').map(i => i.call_id).sort()
  assert.deepEqual(calls, outputs)
})

test('anthropic tool_use and tool_result stay paired', () => {
  const result = foldBody(anthropicBody(8), { foldAtUnits: 8 })
  const uses = new Set()
  const results = new Set()
  for (const message of result.body.messages) {
    if (!Array.isArray(message.content)) continue
    for (const part of message.content) {
      if (part.type === 'tool_use') uses.add(part.id)
      if (part.type === 'tool_result') results.add(part.tool_use_id)
    }
  }
  assert.deepEqual([...uses].sort(), [...results].sort())
})

test('a server-stateful request is refused, not folded', () => {
  const body = { ...responsesBody(8), previous_response_id: 'resp_1' }
  assert.equal(foldBody(body, { foldAtUnits: 8 }).rejected, 'server-stateful')
})

test('a conversation-scoped request is refused', () => {
  const body = { ...responsesBody(8), conversation: 'conv_1' }
  assert.equal(foldBody(body, { foldAtUnits: 8 }).rejected, 'server-stateful')
})

test('a body with nothing worth folding is refused', () => {
  const body = { input: [{ type: 'message', role: 'user', content: 'only' }] }
  assert.equal(foldBody(body, { foldAtUnits: 8 }).rejected, 'below-threshold')
})

test('folding tiny messages still shrinks the payload', () => {
  // Sharing one archive stream means the header is paid once, so even very
  // short messages fold without growing the body.
  const body = responsesBody(8, 4)
  const result = foldBody(body, { foldAtUnits: 8 })
  assert.equal(result.rejected, undefined)
  assert.ok(result.stats.growth < 0, `expected shrink, got ${result.stats.growth}`)
})

test('an already folded body is not folded again', () => {
  const once = foldBody(responsesBody(8), { foldAtUnits: 8 })
  assert.equal(once.rejected, undefined, `first fold should succeed: ${once.rejected}`)
  const twice = foldBody(once.body, { foldAtUnits: 8 })
  // The fold left zero model turns, so the second pass is below the threshold
  // and never even selects a span. Either rejection proves idempotence.
  assert.ok(['below-threshold', 'no-foldable-span'].includes(twice.rejected),
    `second fold must refuse, got ${twice.rejected}`)
})

// ── transform contract ────────────────────────────────────────────────────

const transform = createEgressTransform({ foldAtUnits: 8 })

const ctxOf = (body, over = {}) => ({
  sessionId: 's', upstreamUrl: 'https://x', method: 'POST', url: 'https://x', headers: {},
  body: JSON.stringify(body), protocol: 'responses', model: 'm', stage: 'initial', ...over,
})

test('the transform declares its id', () => {
  assert.equal(transform.id, EGRESS_ID)
})

test('the transform folds an initial-stage request', async () => {
  const result = await transform.transform(ctxOf(responsesBody(8)))
  assert.ok(result)
  assert.match(result.reason, /units/)
})

test('the transform also folds a retry-stage request', async () => {
  const result = await transform.transform(ctxOf(responsesBody(8), { stage: 'retry' }))
  assert.ok(result)
})

test('the transform leaves the compression loop alone', async () => {
  assert.equal(await transform.transform(ctxOf(responsesBody(8), { stage: 'loop' })), undefined)
})

test('the transform ignores non-POST methods', async () => {
  assert.equal(await transform.transform(ctxOf(responsesBody(8), { method: 'GET' })), undefined)
})

test('the transform ignores an unparseable body', async () => {
  assert.equal(await transform.transform({ ...ctxOf({}), body: '{not json' }), undefined)
})

test('the transform ignores a body with no conversation field', async () => {
  assert.equal(await transform.transform(ctxOf({ model: 'm' })), undefined)
})

test('the transform accepts a Buffer body', async () => {
  const ctx = ctxOf(responsesBody(8))
  ctx.body = Buffer.from(ctx.body, 'utf8')
  assert.ok(await transform.transform(ctx))
})

test('a disabled transform does nothing', async () => {
  const off = createEgressTransform({ enabled: false, foldAtUnits: 8 })
  assert.equal(await off.transform(ctxOf(responsesBody(8))), undefined)
})

test('the transform never throws on hostile input', async () => {
  for (const body of [null, 0, 'str', [], { input: 'not-an-array' }, { input: [null] }]) {
    const ctx = { ...ctxOf({}), body: JSON.stringify(body) }
    await assert.doesNotReject(() => transform.transform(ctx))
  }
})
