import { test } from 'node:test'
import assert from 'node:assert/strict'

import { archiveTexts, archiveChars, splitFragments, isArchiveText, ARCHIVE_HEADER, ARCHIVE_CHUNK_CHARS } from '../core/archive.js'

test('fragment text starts with the idempotence header', () => {
  const [text] = archiveTexts(['assistant: hi'])
  assert.ok(text.startsWith(ARCHIVE_HEADER))
})

test('fragment identity is content-derived and stable', () => {
  assert.deepEqual(archiveTexts(['assistant: same']), archiveTexts(['assistant: same']))
})

test('different payloads get different identities', () => {
  const a = archiveTexts(['assistant: a'])[0]
  const b = archiveTexts(['assistant: b'])[0]
  assert.notEqual(a.split('\n')[0], b.split('\n')[0])
})

test('a large payload splits into numbered fragments', () => {
  const texts = archiveTexts(['assistant: ' + 'x'.repeat(ARCHIVE_CHUNK_CHARS * 3)])
  assert.ok(texts.length >= 3)
  assert.match(texts[0], / 1\/\d+\n/)
  assert.match(texts.at(-1), new RegExp(` ${texts.length}/${texts.length}\\n`))
})

test('every fragment stays within the chunk budget', () => {
  for (const text of archiveTexts(['user: ' + 'y'.repeat(ARCHIVE_CHUNK_CHARS * 4)])) {
    assert.ok(text.length <= ARCHIVE_CHUNK_CHARS + 64, `fragment too large: ${text.length}`)
  }
})

test('splitting never separates a surrogate pair', () => {
  const raw = 'a'.repeat(10) + '\u{1F600}' + 'b'.repeat(10)
  for (const piece of splitFragments(raw, 11)) {
    assert.ok(!/^[\uDC00-\uDFFF]/.test(piece), 'fragment starts with a low surrogate')
    assert.ok(!/[\uD800-\uDBFF]$/.test(piece), 'fragment ends with a high surrogate')
  }
})

test('splitFragments covers the whole input', () => {
  const raw = 'z'.repeat(5000)
  assert.equal(splitFragments(raw, 999).join(''), raw)
})

test('archiveChars matches the built text length', () => {
  const renderings = ['user: ' + 'q'.repeat(2000)]
  const sum = archiveTexts(renderings).reduce((acc, text) => acc + text.length, 0)
  assert.equal(archiveChars(renderings), sum)
})

test('isArchiveText recognises only our header', () => {
  assert.equal(isArchiveText(`${ARCHIVE_HEADER} abc 1/1`), true)
  assert.equal(isArchiveText('ordinary user text'), false)
  assert.equal(isArchiveText(undefined), false)
})
