import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
const MODULE = new URL('../config-lock.js', import.meta.url).href
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'turnfold-lock-test-'))
  const file = join(directory, 'synthetic-counter.json')
  writeFileSync(file, JSON.stringify({ count: 0 }))
  return { directory, file, count: () => JSON.parse(readFileSync(file, 'utf8')).count }
}

// An independent sentinel detects simultaneous entry; the counter also proves
// that every successful read/modify/write completed without a lost update.
async function increment(file) {
  const sentinel = file + '.critical-section'
  const handle = await fs.open(sentinel, 'wx')
  try {
    const value = JSON.parse(await fs.readFile(file, 'utf8'))
    await pause(3)
    await fs.writeFile(file, JSON.stringify({ count: value.count + 1 }))
  } finally {
    await handle.close()
    await fs.unlink(sentinel)
  }
}

function worker(t, mode, file, iterations = 1) {
  const child = spawn(process.execPath, [SELF, '--turnfold-lock-worker', mode, file, String(iterations)], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
  })
  let output = '', error
  const messages = []
  child.stdout.on('data', bytes => { output += bytes.toString() })
  child.stderr.on('data', bytes => { output += bytes.toString() })
  child.on('message', message => { messages.push(message) })
  child.on('error', value => { error = value })
  const completion = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal, output, error })))
  t.after(async () => {
    // These are only children spawned by this test; no PID discovery or
    // unrelated process termination is used for failure cleanup.
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    await completion
  })
  const waitFor = (kind, timeout = 10000) => {
    const previous = messages.find(message => message.kind === kind)
    if (previous) return Promise.resolve(previous)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('worker timed out waiting for ' + kind + ': ' + output)), timeout)
      const onMessage = message => { if (message.kind === kind) finish(undefined, message) }
      const onClose = () => finish(new Error('worker exited before ' + kind + ': ' + output))
      const finish = (failure, message) => {
        clearTimeout(timer)
        child.off('message', onMessage)
        child.off('close', onClose)
        if (failure) reject(failure)
        else resolve(message)
      }
      child.on('message', onMessage)
      child.on('close', onClose)
    })
  }
  return { child, completion, messages, waitFor, start: () => child.send({ kind: 'start' }) }
}

async function successful(instance) {
  const result = await instance.completion
  assert.ifError(result.error)
  assert.equal(result.code, 0, 'child failed: ' + result.output)
  assert.equal(result.signal, null, 'child terminated unexpectedly: ' + result.output)
  assert.ok(instance.messages.some(message => message.kind === 'finished'), 'child never completed its writes: ' + result.output)
}

async function runWorker() {
  const [, , , mode, file, rawIterations] = process.argv
  const { withConfigLock } = await import(MODULE)
  process.send({ kind: 'ready' })
  await once(process, 'message')
  process.send({ kind: 'attempting' })
  if (mode === 'hold') {
    await withConfigLock(file, async () => {
      process.send({ kind: 'acquired' })
      await new Promise(() => { setInterval(() => {}, 1000) })
    })
  } else {
    const iterations = Number(rawIterations)
    for (let index = 0; index < iterations; index++) await withConfigLock(file, () => increment(file))
    process.send({ kind: 'finished', iterations })
    process.disconnect()
  }
}

if (process.argv[2] === '--turnfold-lock-worker') {
  try { await runWorker() }
  catch (error) {
    process.stderr.write(String(error.stack ?? error) + '\n')
    process.exitCode = 1
    if (process.connected) process.disconnect()
  }
} else {
  test('multiple Node processes preserve every locked counter increment', { timeout: 25000 }, async t => {
    const space = fixture()
    const writers = Array.from({ length: 4 }, () => worker(t, 'write', space.file, 15))
    await Promise.all(writers.map(writer => writer.waitFor('ready')))
    for (const writer of writers) writer.start()
    await Promise.all(writers.map(successful))
    assert.equal(space.count(), 60, 'cross-process read/modify/write lost an update')
  })

  test('a waiter acquires after this test terminates its own lock holder', { timeout: 20000 }, async t => {
    const space = fixture()
    const holder = worker(t, 'hold', space.file)
    await holder.waitFor('ready')
    holder.start()
    await holder.waitFor('acquired')
    const waiter = worker(t, 'write', space.file)
    await waiter.waitFor('ready')
    waiter.start()
    await waiter.waitFor('attempting')
    await pause(100)
    assert.equal(waiter.messages.some(message => message.kind === 'finished'), false, 'a live holder must retain exclusive access')
    assert.equal(space.count(), 0)
    assert.equal(holder.child.kill('SIGTERM'), true, 'failed to terminate the test-owned holder')
    await holder.completion
    await successful(waiter)
    assert.equal(space.count(), 1, 'a dead holder prevented the next writer from acquiring')
  })

  test('independent module instances in one process share the same configuration lock', { timeout: 20000 }, async () => {
    const space = fixture()
    const instances = await Promise.all(Array.from({ length: 6 }, (_, index) => import(MODULE + '?lock-instance=' + index)))
    let active = 0
    const writes = instances.map(async ({ withConfigLock }) => {
      for (let index = 0; index < 4; index++) await withConfigLock(space.file, async () => {
        active++
        try {
          assert.equal(active, 1, 'independent instances entered the same critical section')
          await increment(space.file)
        } finally { active-- }
      })
    })
    await Promise.all(writes)
    assert.equal(space.count(), 24)
    assert.equal(active, 0)
  })

  test('an operation error releases the lock for the next independent caller', { timeout: 10000 }, async () => {
    const space = fixture()
    const first = await import(MODULE + '?failure-owner')
    const next = await import(MODULE + '?failure-successor')
    await assert.rejects(first.withConfigLock(space.file, async () => { throw new Error('synthetic critical-section failure') }), /synthetic critical-section failure/)
    await next.withConfigLock(space.file, () => increment(space.file))
    assert.equal(space.count(), 1)
  })
}
