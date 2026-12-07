import { test } from 'node:test'
import assert from 'node:assert/strict'

import { normalizeUpstreamOrigins } from '../core/origins.js'
import { DEFAULTS, readSettings } from '../settings.js'
import { Config } from '../index.js'

test('missing and non-array origin settings grant no replay archival destinations', () => {
  for (const value of [undefined, null, '', 'https://api.example.com', {}, 1, true]) {
    assert.deepEqual(normalizeUpstreamOrigins(value), [], String(value))
    assert.deepEqual(readSettings({ replayUpstreamOrigins: value }).replayUpstreamOrigins, [], String(value))
  }
  assert.deepEqual(DEFAULTS.replayUpstreamOrigins, [])
  assert.equal(Object.isFrozen(DEFAULTS.replayUpstreamOrigins), true)
  assert.deepEqual(readSettings().replayUpstreamOrigins, [])
})

test('origins are trimmed, canonicalized and deduplicated in first-seen order', () => {
  assert.deepEqual(normalizeUpstreamOrigins([
    ' HTTPS://API.EXAMPLE.COM:443/ ',
    'https://api.example.com',
    'http://LOCALHOST:80/',
    'http://localhost',
    'https://other.example/',
  ]), ['https://api.example.com', 'http://localhost', 'https://other.example'])
})

test('explicit HTTP origins and nondefault ports stay distinct', () => {
  assert.deepEqual(normalizeUpstreamOrigins([
    'https://api.example.com',
    'https://api.example.com:8443/',
    'http://api.example.com/',
    'http://127.0.0.1:23456',
    'http://[::1]:23456/',
  ]), [
    'https://api.example.com',
    'https://api.example.com:8443',
    'http://api.example.com',
    'http://127.0.0.1:23456',
    'http://[::1]:23456',
  ])
})

test('invalid origins cannot silently grant replay archival', () => {
  for (const value of [
    '', '   ', 'not a URL', '/v1/responses', '//api.example.com',
    'ftp://api.example.com', 'file:///tmp/replay', 'data:text/plain,replay',
    'https://user@api.example.com', 'https://user:secret@api.example.com',
    'https://api.example.com/v1', 'https://api.example.com/?key=value',
    'https://api.example.com/#section', 'https://api.example.com:99999',
    null, undefined, 1, true, {}, [],
  ]) assert.deepEqual(normalizeUpstreamOrigins([value]), [], String(value))
})

test('valid entries survive alongside rejected origin entries', () => {
  assert.deepEqual(normalizeUpstreamOrigins([
    'https://api.example.com/v1',
    'https://selected.example/',
    null,
    'https://user:secret@selected.example',
    'http://127.0.0.1:23456',
    'https://selected.example:443',
  ]), ['https://selected.example', 'http://127.0.0.1:23456'])
})

test('readSettings freezes an independent normalized origin snapshot without mutating input', () => {
  const origins = [' HTTPS://API.EXAMPLE.COM:443/ ', 'https://api.example.com', 'invalid']
  const before = [...origins]
  const settings = readSettings({ replayUpstreamOrigins: origins })
  assert.deepEqual(origins, before)
  assert.deepEqual(settings.replayUpstreamOrigins, ['https://api.example.com'])
  assert.notEqual(settings.replayUpstreamOrigins, origins)
  assert.equal(Object.isFrozen(settings), true)
  assert.equal(Object.isFrozen(settings.replayUpstreamOrigins), true)
  origins.push('https://later.example')
  assert.deepEqual(settings.replayUpstreamOrigins, ['https://api.example.com'])
  assert.throws(() => settings.replayUpstreamOrigins.push('https://later.example'), TypeError)
})

test('readSettings resolves a volatile origin getter once for each snapshot', () => {
  let reads = 0
  const config = {
    replayUpstreamOrigins: {
      get() {
        reads++
        return reads === 1 ? [' HTTPS://API.EXAMPLE.COM:443/ '] : ['https://later.example']
      },
    },
  }
  const first = readSettings(config)
  assert.equal(reads, 1)
  assert.deepEqual(first.replayUpstreamOrigins, ['https://api.example.com'])
  const second = readSettings(config)
  assert.equal(reads, 2)
  assert.deepEqual(second.replayUpstreamOrigins, ['https://later.example'])
  assert.deepEqual(first.replayUpstreamOrigins, ['https://api.example.com'])
})

test('the schema exposes an empty origin list by default and accepts only string arrays', () => {
  assert.deepEqual(readSettings(Config({})).replayUpstreamOrigins, [])
  assert.deepEqual(readSettings(Config({ replayUpstreamOrigins: [' HTTPS://API.EXAMPLE.COM:443/ '] })).replayUpstreamOrigins,
    ['https://api.example.com'])
  assert.throws(() => Config({ replayUpstreamOrigins: 'https://api.example.com' }))
  assert.throws(() => Config({ replayUpstreamOrigins: [42] }))
})
