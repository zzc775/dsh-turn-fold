import * as fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

// Lamport's bakery protocol, with one private ticket per contender. A process
// only removes its own ticket: reclaiming another owner's shared lock would
// otherwise race a replacement owner. Dead-process tickets never block.
export async function withConfigLock(file, operation) {
  const directory = `${file}.turnfold.lock`
  try { await fs.mkdir(directory, { mode: 0o700 }) } catch (error) { if (error.code !== 'EEXIST') throw error }
  const directoryStat = await fs.lstat(directory)
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw new Error('unsafe-lock-directory')
  const name = `${process.pid}.${randomUUID()}.json`
  const mine = `${directory}/${name}`
  const alive = pid => { try { process.kill(pid, 0); return true } catch (error) { return error.code !== 'ESRCH' } }
  async function participants() {
    const result = []
    for (const candidate of await fs.readdir(directory)) {
      if (!/^[1-9][0-9]*[.][a-f0-9-]{36}[.]json$/u.test(candidate)) continue
      if (!alive(Number(candidate.split('.')[0]))) continue
      try {
        const ticket = JSON.parse(await fs.readFile(`${directory}/${candidate}`, 'utf8'))
        result.push({ ...ticket, name: candidate })
      } catch (error) {
        if (error.code !== 'ENOENT') result.push({ name: candidate, choosing: true })
      }
    }
    return result
  }
  try {
    await fs.writeFile(mine, JSON.stringify({ choosing: true }), { flag: 'wx', mode: 0o600 })
    const number = 1 + Math.max(0, ...(await participants()).map(entry => Number.isSafeInteger(entry.ticket) ? entry.ticket : 0))
    await atomicWrite(mine, JSON.stringify({ choosing: false, ticket: number }))
    for (let attempt = 0; attempt < 1000; attempt++) {
      const waiting = (await participants()).some(entry => entry.name !== name && (entry.choosing !== false
        || !Number.isSafeInteger(entry.ticket) || entry.ticket < number || (entry.ticket === number && entry.name < name)))
      if (!waiting) return await operation()
      await pause(25)
    }
    throw Object.assign(new Error('config-lock-timeout'), { adapterCode: 'config-lock-timeout' })
  } finally { await fs.unlink(mine).catch(() => {}) }
}

export async function atomicWrite(file, text, expected) {
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, text, { flag: 'wx', mode: 0o600 })
    for (let attempt = 0; ; attempt++) {
      if (expected !== undefined && await fs.readFile(file, 'utf8') !== expected) {
        throw Object.assign(new Error('config-changed'), { adapterCode: 'config-changed', status: 409 })
      }
      try { await fs.rename(temporary, file); break } catch (error) {
        // Windows readers can briefly deny ReplaceFile while their handle is
        // open. Keep the complete temporary file until a bounded retry succeeds.
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 49) throw error
        await pause(10)
      }
    }
  } finally { await fs.unlink(temporary).catch(() => {}) }
}
