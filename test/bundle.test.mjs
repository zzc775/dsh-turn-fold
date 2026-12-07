import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { build } from '../scripts/bundle-egress.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BUNDLE = resolve(ROOT, 'placement/egress-standalone.mjs')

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

test('the bundle is up to date with its sources', () => {
  assert.equal(readFileSync(BUNDLE, 'utf8'), build(),
    'placement/egress-standalone.mjs is stale — run node scripts/bundle-egress.mjs')
})

test('the bundle has no relative imports', () => {
  const text = readFileSync(BUNDLE, 'utf8')
  const specifiers = [...text.matchAll(/^import\s+(?:[\s\S]*?\s+from\s+)?'([^']+)'/gm)].map(m => m[1])
  for (const specifier of specifiers) {
    assert.ok(specifier.startsWith('node:'), `unexpected import ${specifier} — the bundle must be self-contained`)
  }
})

test('the bundle exports a transform with the declared id', async () => {
  const module = await import(pathToFileURL(BUNDLE).href)
  const transform = module.default
  assert.equal(transform.id, 'turnfold')
  assert.equal(typeof transform.transform, 'function')
})

test('the bundled transform folds a real-shaped body', async () => {
  const { createEgressTransform } = await import(pathToFileURL(BUNDLE).href)
  const transform = createEgressTransform({ foldAtUnits: 8 })
  const result = await transform.transform({
    sessionId: 's', method: 'POST', headers: {}, protocol: 'responses', stage: 'initial',
    body: JSON.stringify(responsesBody(8)),
  })
  assert.ok(result, 'expected a fold')
  const out = JSON.parse(result.body)
  const calls = out.input.filter(i => i.type === 'function_call').map(i => i.call_id).sort()
  const outputs = out.input.filter(i => i.type === 'function_call_output').map(i => i.call_id).sort()
  assert.deepEqual(calls, outputs)
})

test('the bundled transform matches the source transform', async () => {
  const bundled = (await import(pathToFileURL(BUNDLE).href)).default
  const source = (await import(pathToFileURL(resolve(ROOT, 'placement/egress.js')).href)).default
  const ctx = {
    sessionId: 's', method: 'POST', headers: {}, protocol: 'responses', stage: 'initial',
    body: JSON.stringify(responsesBody(8)),
  }
  const a = await bundled.transform(ctx)
  const b = await source.transform(ctx)
  assert.equal(a?.body, b?.body)
})
