import { test } from 'node:test'
import assert from 'node:assert/strict'

import { normalize, denormalize } from '../protocol/index.js'
import { foldBody, createEgressTransform } from '../placement/egress.js'
import { isArchiveText } from '../core/archive.js'

const repeat = size => 'x'.repeat(size)

function completedTurn(index) {
  return [
    {
      type: 'reasoning', id: 'rs_' + index, status: 'completed',
      summary: [{ type: 'summary_text', text: 'SUMMARY_' + index + ' ' + repeat(300) }],
      content: [{ type: 'reasoning_text', text: 'VISIBLE_REASONING_' + index }],
      encrypted_content: 'PRIVATE_REPLAY_' + index + '_' + repeat(600),
    },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ANSWER_' + index + ' ' + repeat(300) }] },
    { type: 'function_call', call_id: 'call_' + index, name: 'probe', arguments: '{"note":"ARGUMENT_' + index + '"}' },
    { type: 'function_call_output', call_id: 'call_' + index, output: 'RESULT_' + index },
  ]
}

function history(count = 106) {
  return {
    model: 'test-model', store: false, temperature: 0.4,
    input: [
      { role: 'user', content: 'ORIGINAL_TASK' },
      ...Array.from({ length: count }, (_, index) => completedTurn(index)).flat(),
      { role: 'user', content: 'LATEST_INSTRUCTION' },
    ],
  }
}

function archiveText(body) {
  return body.input.filter(item => item.role === 'user' && isArchiveText(item.content))
    .map(item => item.content).join('\n')
}

const options = { foldAtUnits: 60, foldCompletedReplay: true, keepRecentUnits: 12, replayUpstreamOrigins: ['https://api.example.com'] }

test('encrypted replay is protected unless the caller explicitly enables completed replay folding', () => {
  const body = history()
  const plain = foldBody(body, { foldAtUnits: 60 })
  assert.equal(plain.rejected, 'no-foldable-span')
  const disabled = foldBody(body, { ...options, foldCompletedReplay: false })
  assert.equal(disabled.rejected, 'no-foldable-span')
})

test('completed encrypted turns archive visible original text and keep twelve complete replay turns', () => {
  const body = history()
  const snapshot = JSON.stringify(body)
  const result = foldBody(body, options)
  assert.equal(result.rejected, undefined)
  assert.equal(result.stats.beforeUnits, 106)
  assert.equal(result.stats.afterUnits, 12)
  assert.equal(result.body.model, body.model)
  assert.equal(result.body.temperature, body.temperature)
  assert.equal(result.body.store, false)
  assert.equal(result.body.input[0], body.input[0])
  assert.equal(result.body.input.at(-1), body.input.at(-1))
  const text = archiveText(result.body)
  for (let index = 0; index < 94; index++) {
    for (const marker of ['SUMMARY_', 'VISIBLE_REASONING_', 'ANSWER_', 'ARGUMENT_', 'RESULT_']) {
      assert.ok(text.includes(marker + index), marker + index + ' must survive verbatim')
    }
    assert.equal(text.includes('PRIVATE_REPLAY_' + index + '_'), false, 'ciphertext must not become user text')
  }
  const kept = body.input.slice(1 + 94 * 4, -1)
  const actual = result.body.input.slice(-1 - kept.length, -1)
  assert.equal(actual.length, kept.length)
  actual.forEach((item, index) => assert.equal(item, kept[index], 'recent wire objects remain exactly original'))
  assert.equal(JSON.stringify(body), snapshot, 'input must not be mutated')
  assert.ok(Buffer.byteLength(JSON.stringify(result.body)) <= Buffer.byteLength(snapshot) * 1.02)
})

test('the replay mode defaults to a twelve-turn tail even when the caller omits its tail option', () => {
  const result = foldBody(history(), { foldAtUnits: 60, foldCompletedReplay: true })
  assert.equal(result.rejected, undefined)
  assert.equal(result.stats.afterUnits, 12)
})

test('normalization with replay folding still round-trips original ciphertext when no fold is selected', () => {
  const input = history(2).input
  const parsed = normalize('responses', input, { foldCompletedReplay: true })
  const roundTrip = denormalize(parsed.adapter, parsed.items)
  assert.deepEqual(roundTrip, input)
  roundTrip.forEach((item, index) => assert.equal(item, input[index]))
})

test('an unfinished tool call keeps its reasoning and call together outside the archive', () => {
  const body = history()
  const reasoning = { type: 'reasoning', summary: [], encrypted_content: 'PENDING_REPLAY' }
  const call = { type: 'function_call', call_id: 'pending', name: 'probe', arguments: '{"pending":true}' }
  body.input.splice(-1, 0, reasoning, call)
  const result = foldBody(body, options)
  assert.equal(result.rejected, undefined)
  assert.ok(result.body.input.includes(reasoning))
  assert.ok(result.body.input.includes(call))
  assert.equal(archiveText(result.body).includes('PENDING_REPLAY'), false)
  assert.equal(archiveText(result.body).includes('"pending":true'), false)
})

test('a duplicate call result cannot be archived as a completed replay chain', () => {
  const body = history()
  const old = body.input.slice(1, 5)
  const duplicate = { type: 'function_call_output', call_id: 'call_0', output: 'DUPLICATE_RESULT' }
  body.input.splice(5, 0, duplicate)
  const result = foldBody(body, options)
  assert.equal(result.rejected, undefined)
  old.forEach(item => assert.ok(result.body.input.includes(item)))
  assert.ok(result.body.input.includes(duplicate))
})

test('media output protects its entire old replay group', () => {
  const body = history()
  const media = { type: 'function_call_output', call_id: 'call_0', output: [{ type: 'input_image', image_url: 'data:image/png;base64,LOCAL_FIXTURE' }] }
  body.input[4] = media
  const protectedTurn = body.input.slice(1, 5)
  const result = foldBody(body, options)
  assert.equal(result.rejected, undefined)
  protectedTurn.forEach(item => assert.ok(result.body.input.includes(item)))
  assert.equal(archiveText(result.body).includes('LOCAL_FIXTURE'), false)
})

test('redacted or still-generating reasoning remains protected even in replay-folding mode', () => {
  for (const patch of [{ redacted: true }, { status: 'in_progress' }, { status: 'incomplete' }]) {
    const body = history()
    body.input[1] = { ...body.input[1], ...patch }
    const protectedTurn = body.input.slice(1, 5)
    const result = foldBody(body, options)
    assert.equal(result.rejected, undefined)
    protectedTurn.forEach(item => assert.ok(result.body.input.includes(item)))
  }
})

test('unknown visible reasoning or fields are preserved instead of being silently removed', () => {
  for (const patch of [
    { content: [{ type: 'future_visual_thought', data: 'UNKNOWN_PAYLOAD' }] },
    { future_visible_payload: 'UNKNOWN_PAYLOAD' },
  ]) {
    const body = history()
    body.input[1] = { ...body.input[1], ...patch }
    const protectedTurn = body.input.slice(1, 5)
    const result = foldBody(body, options)
    assert.equal(result.rejected, undefined)
    protectedTurn.forEach(item => assert.ok(result.body.input.includes(item)))
  }
})

test('server-side conversation state is rejected in replay-folding mode', () => {
  for (const state of [{ previous_response_id: 'resp_remote' }, { conversation: 'conv_remote' }]) {
    assert.equal(foldBody({ ...history(), ...state }, options).rejected, 'server-stateful')
  }
})

test('the egress transform passes the explicit replay choice and tail to the pure fold', async () => {
  const body = history()
  const transform = createEgressTransform({ ...options, keepRecentUnits: 3 })
  const result = await transform.transform({ method: 'POST', stage: 'initial', protocol: 'responses',
    upstreamUrl: 'https://api.example.com/v1/responses', body: JSON.stringify(body) })
  assert.ok(result)
  assert.match(result.reason, /106->3 units/)
  const wire = JSON.parse(result.body)
  assert.equal(wire.input.filter(item => typeof item.encrypted_content === 'string').length, 3)
  assert.equal(archiveText(wire).includes('PRIVATE_REPLAY_'), false)
})

test('global egress does not archive encrypted replay for other or unknown upstream origins', async () => {
  const body = history()
  const transform = createEgressTransform(options)
  for (const upstreamUrl of [
    undefined, '', 'not a URL', '/v1/responses',
    'https://api.openai.com/v1/responses',
    'http://api.example.com/v1/responses',
    'https://api.example.com.evil.example/v1/responses',
    'https://api.example.com@evil.example/v1/responses',
    'https://evil.example/api.example.com/v1/responses',
    'https://api.example.com:444/v1/responses',
    'https://ignored:secret@api.example.com/v1/responses',
  ]) {
    const result = await transform.transform({ method: 'POST', stage: 'initial', protocol: 'responses',
      upstreamUrl, body: JSON.stringify(body) })
    assert.equal(result, undefined, String(upstreamUrl) + ' must keep encrypted replay untouched')
  }
})

test('origin matching allows the configured HTTPS origin with normal paths and default port', async () => {
  const body = history()
  const transform = createEgressTransform(options)
  for (const upstreamUrl of [
    'https://api.example.com/responses',
    'https://API.EXAMPLE.COM:443/v1/responses?request=test',
  ]) {
    const result = await transform.transform({ method: 'POST', stage: 'initial', protocol: 'responses',
      upstreamUrl, body: JSON.stringify(body) })
    assert.ok(result, upstreamUrl + ' must match the exact normalized HTTPS origin')
    assert.match(result.reason, /106->12 units/)
  }
})

test('an explicit factory origin list replaces rather than broadens the default replay scope', async () => {
  const body = history()
  const transform = createEgressTransform({ ...options, replayUpstreamOrigins: ['https://selected.example'] })
  const context = { method: 'POST', stage: 'initial', protocol: 'responses', body: JSON.stringify(body) }
  assert.equal(await transform.transform({ ...context, upstreamUrl: 'https://api.example.com/v1/responses' }), undefined)
  const result = await transform.transform({ ...context, upstreamUrl: 'https://selected.example/v1/responses' })
  assert.ok(result)
  assert.match(result.reason, /106->12 units/)
})

test('an empty factory origin list never enables replay archival', async () => {
  const transform = createEgressTransform({ ...options, replayUpstreamOrigins: [] })
  assert.equal(await transform.transform({ method: 'POST', stage: 'initial', protocol: 'responses',
    upstreamUrl: 'https://api.example.com/v1/responses', body: JSON.stringify(history()) }), undefined)
})

test('omitting the factory origin list preserves encrypted replay even when archival is enabled', async () => {
  const { replayUpstreamOrigins, ...unscoped } = options
  const transform = createEgressTransform(unscoped)
  for (const upstreamUrl of ['https://api.example.com/v1/responses', 'https://selected.example/v1/responses']) {
    assert.equal(await transform.transform({ method: 'POST', stage: 'initial', protocol: 'responses',
      upstreamUrl, body: JSON.stringify(history()) }), undefined)
  }
})

test('invalid configured origins never grant encrypted replay archival', async () => {
  const body = JSON.stringify(history())
  for (const candidate of [
    'not-a-url', '/relative', 'ftp://api.example.com', 'file:///tmp/local',
    'https://api.example.com/path', 'https://api.example.com?query=1',
    'https://api.example.com#fragment', 'https://secret@api.example.com',
    'https://user:secret@api.example.com', null, 42,
  ]) {
    const transform = createEgressTransform({ ...options, replayUpstreamOrigins: [candidate] })
    assert.equal(await transform.transform({ method: 'POST', stage: 'initial', protocol: 'responses',
      upstreamUrl: 'https://api.example.com/v1/responses', body }), undefined, String(candidate))
  }
})

test('an explicitly configured non-default HTTPS port and local HTTP origin are scoped exactly', async () => {
  const body = JSON.stringify(history())
  const transform = createEgressTransform({ ...options, replayUpstreamOrigins: ['https://api.example.com:8443', 'http://127.0.0.1:23456'] })
  for (const upstreamUrl of ['https://api.example.com:8443/v1/responses', 'http://127.0.0.1:23456/v1/responses']) {
    assert.ok(await transform.transform({ method: 'POST', stage: 'initial', protocol: 'responses', upstreamUrl, body }))
  }
  for (const upstreamUrl of ['https://api.example.com/v1/responses', 'https://127.0.0.1:23456/v1/responses', 'http://127.0.0.1:23457/v1/responses']) {
    assert.equal(await transform.transform({ method: 'POST', stage: 'initial', protocol: 'responses', upstreamUrl, body }), undefined)
  }
})
