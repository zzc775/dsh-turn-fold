/**
 * billion-context registration.
 *
 * Registers this plugin's egress transform in bili's configuration file. The
 * adapter's whole job is to edit one entry of `egressTransforms` without
 * disturbing a single other byte of the user's file, and to be able to prove
 * afterwards that the module it points at is the module it wrote.
 *
 * Two properties make that possible:
 *
 *  - **Byte-preserving edits.** `topLevelRanges` locates the top-level value
 *    spans of the JSON text, so replacing `egressTransforms` never reformats,
 *    reorders, or re-escapes anything else in the file.
 *  - **Self-verifying modules.** The generated module carries a header with the
 *    settings and the source hash, and its FILENAME is the hash of its own
 *    bytes. A module whose name, header, and content disagree is reported as a
 *    conflict instead of being silently trusted.
 */

import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { withConfigLock } from '../config-lock.js'
import { normalizeUpstreamOrigins } from '../core/origins.js'

export const ID = 'turnfold'
const HEADER = '// TurnFold managed egress v2 '
const DEFAULT_EXPORT = 'export default createEgressTransform()'
const MAX_BYTES = 4 * 1024 * 1024
const MODULE_DIR = '.turnfold'
const MODULE_PATTERN = /^turnfold-[a-f0-9]{64}\.mjs$/u
const hash = value => createHash('sha256').update(value).digest('hex')
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const missing = error => error?.code === 'ENOENT'
const failure = (code, status = 409) => Object.assign(new Error(code), { adapterCode: code, status })
const checkSignal = signal => { if (signal?.aborted) throw failure('operation-cancelled', 499) }

/** Follow bili's documented environment/default path rules, without scanning profiles. */
export async function locateConfig({ env = process.env, home = homedir(), cwd = process.cwd(), io = fs } = {}) {
  const directory = path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'billion-context')
  const selected = env.BILI_CONFIG_FILE
  if (!selected) return { configPath: path.resolve(directory, 'billion-context.json'), configSource: 'default' }
  const candidate = path.resolve(cwd, selected)
  if (!/[/\\]/u.test(selected)) {
    try { await io.lstat(candidate) } catch (error) {
      if (!missing(error)) throw error
      return { configPath: path.resolve(directory, `${selected}.json`), configSource: 'environment' }
    }
  }
  return { configPath: candidate, configSource: 'environment' }
}

/** Only the settings this adapter persists. */
function snapshot(settings) {
  return {
    enabled: settings.enabled === true,
    foldAtUnits: settings.foldAtUnits,
    keepRecentUnits: settings.keepRecentUnits ?? 12,
    foldCompletedReplay: settings.foldCompletedReplay === true,
    replayUpstreamOrigins: normalizeUpstreamOrigins(settings.replayUpstreamOrigins),
    overhead: settings.overhead,
  }
}

function validSettings(settings, allowLegacy = false) {
  if (!isObject(settings) || typeof settings.enabled !== 'boolean'
    || typeof settings.overhead !== 'number' || !Number.isFinite(settings.overhead)
    || settings.overhead < 0 || settings.overhead > 1) return false
  const keys = Object.keys(settings).sort().join(',')
  // Legacy shapes are accepted only while verifying an existing managed file.
  // Its original settings, footer and source hash are checked verbatim before
  // it can be migrated; new modules always capture the complete current shape.
  if (allowLegacy && keys === 'enabled,overhead') return true
  if (!Number.isInteger(settings.foldAtUnits) || settings.foldAtUnits < 8 || settings.foldAtUnits > 95) return false
  if (allowLegacy && keys === 'enabled,foldAtUnits,overhead') return true
  if (!Number.isInteger(settings.keepRecentUnits) || settings.keepRecentUnits < 0 || settings.keepRecentUnits > 500
    || typeof settings.foldCompletedReplay !== 'boolean') return false
  if (allowLegacy && keys === 'enabled,foldAtUnits,foldCompletedReplay,keepRecentUnits,overhead') return true
  return keys === 'enabled,foldAtUnits,foldCompletedReplay,keepRecentUnits,overhead,replayUpstreamOrigins'
    && Array.isArray(settings.replayUpstreamOrigins)
    && JSON.stringify(settings.replayUpstreamOrigins) === JSON.stringify(normalizeUpstreamOrigins(settings.replayUpstreamOrigins))
}

const footer = settings => `export default createEgressTransform(${JSON.stringify(settings)})`

function generateModule(source, settings, allowLegacy = false) {
  if (!source.endsWith(`${DEFAULT_EXPORT}\n`) || !validSettings(settings, allowLegacy)) {
    throw failure('module-source-invalid', 500)
  }
  const metadata = { settings, sourceSha256: hash(source) }
  return `${HEADER}${JSON.stringify(metadata)}\n${source.slice(0, -`${DEFAULT_EXPORT}\n`.length)}${footer(settings)}\n`
}

/**
 * Locate only top-level value spans. `JSON.parse` validates all strings,
 * escapes and nesting first, so this scanner never has to be authoritative
 * about validity — only about byte offsets.
 */
function topLevelRanges(text) {
  let at = text.charCodeAt(0) === 0xFEFF ? 1 : 0
  const white = () => { while (/\s/u.test(text[at] || '\0')) at++ }
  const stringEnd = start => {
    let cursor = start + 1
    while (cursor < text.length) {
      if (text[cursor] === '\\') cursor += 2
      else if (text[cursor++] === '"') return cursor
    }
    throw failure('invalid-config')
  }
  white(); at++; white()
  const ranges = new Map()
  while (text[at] !== '}') {
    const keyEnd = stringEnd(at)
    const key = JSON.parse(text.slice(at, keyEnd))
    if (ranges.has(key)) throw failure('invalid-config')
    at = keyEnd; white(); at++; white()
    const start = at
    let depth = 0
    while (at < text.length) {
      const char = text[at]
      if (char === '"') { at = stringEnd(at); continue }
      if (char === '[' || char === '{') depth++
      if ((char === '}' || char === ']') && depth === 0) break
      if (char === '}' || char === ']') depth--
      if (char === ',' && depth === 0) break
      at++
    }
    let end = at
    while (/\s/u.test(text[end - 1] || '\0')) end--
    ranges.set(key, { start, end })
    white()
    if (text[at] === ',') { at++; white() }
  }
  return { ranges, close: at }
}

function replaceEntries(document, entries) {
  const value = JSON.stringify(entries, null, 2)
  const range = document.positions.ranges.get('egressTransforms')
  if (range) return `${document.text.slice(0, range.start)}${value}${document.text.slice(range.end)}`
  const close = document.positions.close
  const comma = Object.keys(document.data).length ? ',' : ''
  return `${document.text.slice(0, close)}${comma}\n  "egressTransforms": ${value}\n${document.text.slice(close)}`
}

export function updateEgressText(text, entries) {
  return replaceEntries({ text, data: JSON.parse(text.replace(/^\uFEFF/u, '')), positions: topLevelRanges(text) }, entries)
}

export function createBillionContextAdapter(options = {}) {
  const io = options.io || fs
  const environment = {
    env: options.env || process.env,
    home: options.home || homedir(),
    cwd: options.cwd || process.cwd(),
    io,
  }
  const sourcePath = options.sourcePath ?? new URL('../placement/egress-standalone.mjs', import.meta.url)
  let queue = Promise.resolve()
  const pendingReload = new Set()
  const serial = operation => {
    const result = queue.then(operation)
    queue = result.catch(() => {})
    return result
  }

  const base = location => ({
    adapter: 'billion-context', state: 'unavailable', registered: false,
    canConfigure: false, canRemove: false,
    configPath: location?.configPath || null, configSource: location?.configSource || 'default',
    runtime: 'unknown', moduleVerified: false, enabled: null, foldAtUnits: null,
    keepRecentUnits: null, foldCompletedReplay: null, replayUpstreamOrigins: [], overhead: null, code: null,
  })

  async function readRegular(file, limit = MAX_BYTES) {
    const before = await io.lstat(file)
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1) throw failure('unsafe-file')
    if (before.size > limit) throw failure('file-too-large')
    const handle = await io.open(file, 'r')
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino) throw failure('config-changed')
      const bytes = await handle.readFile()
      if (bytes.length > limit) throw failure('file-too-large')
      return { bytes, stat, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
    } finally { await handle.close() }
  }

  async function readDocument(location) {
    const file = await readRegular(location.configPath)
    let data
    try { data = JSON.parse(file.text.replace(/^\uFEFF/u, '')) } catch { throw failure('invalid-config') }
    if (!isObject(data) || (data.egressTransforms !== undefined && (!Array.isArray(data.egressTransforms)
      || data.egressTransforms.some(entry => !isObject(entry))))) throw failure('invalid-config')
    return { ...file, data, entries: data.egressTransforms || [], positions: topLevelRanges(file.text) }
  }

  /** The module path this adapter is allowed to own. */
  function modulePath(location, entry) {
    if (typeof entry?.module !== 'string') return null
    const module = path.resolve(path.dirname(location.configPath), entry.module)
    const directory = path.join(path.dirname(location.configPath), MODULE_DIR)
    return path.dirname(module) === directory && MODULE_PATTERN.test(path.basename(module)) ? module : null
  }

  async function verifyModule(location, entry) {
    const file = modulePath(location, entry)
    if (!file) throw failure('registration-conflict')
    const directory = await io.lstat(path.dirname(file))
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw failure('module-conflict')
    let current
    try { current = await readRegular(file) } catch { throw failure('module-conflict') }
    if (path.basename(file) !== `turnfold-${hash(current.bytes)}.mjs` || !current.text.startsWith(HEADER)) {
      throw failure('module-conflict')
    }
    const newline = current.text.indexOf('\n')
    let metadata
    try { metadata = JSON.parse(current.text.slice(HEADER.length, newline)) } catch { throw failure('module-conflict') }
    if (!validSettings(metadata?.settings, true) || typeof metadata.sourceSha256 !== 'string') throw failure('module-conflict')
    const ending = `${footer(metadata.settings)}\n`
    if (!current.text.endsWith(ending)) throw failure('module-conflict')
    const source = `${current.text.slice(newline + 1, -ending.length)}${DEFAULT_EXPORT}\n`
    if (hash(source) !== metadata.sourceSha256 || generateModule(source, metadata.settings, true) !== current.text) {
      throw failure('module-conflict')
    }
    if (Object.keys(entry).sort().join(',') !== 'enabled,id,module,priority' || entry.id !== ID
      || entry.priority !== 1000 || entry.enabled !== metadata.settings.enabled) {
      throw failure('registration-conflict')
    }
    return { settings: metadata.settings, sourceSha256: metadata.sourceSha256 }
  }

  async function readSource() {
    const source = await io.readFile(sourcePath, 'utf8')
    if (source.length > MAX_BYTES) throw failure('module-source-too-large', 500)
    return source.endsWith('\n') ? source : `${source}\n`
  }

  async function inspect(location, settings) {
    const document = await readDocument(location)
    const matches = document.entries.filter(entry => entry.id === ID || modulePath(location, entry))
    const result = base(location)
    if (!matches.length) {
      const pending = pendingReload.has(location.configPath)
      Object.assign(result, {
        state: pending ? 'restart-required' : 'unconfigured',
        canConfigure: true,
        runtime: pending ? 'restart-required' : 'unknown',
      })
      return { document, result }
    }
    result.registered = true
    if (matches.length !== 1) throw Object.assign(failure('registration-conflict'), { registered: true })
    let saved
    try { saved = await verifyModule(location, matches[0]) } catch (error) {
      throw Object.assign(error, { registered: true })
    }
    const sourceChanged = saved.sourceSha256 !== hash(await readSource())
    const settingsChanged = !validSettings(saved.settings)
      || JSON.stringify(snapshot(saved.settings)) !== JSON.stringify(snapshot(settings))
    Object.assign(result, saved.settings, {
      state: 'restart-required', runtime: 'restart-required',
      canConfigure: true, canRemove: true, moduleVerified: true,
      code: sourceChanged ? 'source-changed' : settingsChanged ? 'settings-changed' : null,
    })
    return { document, result, entry: matches[0] }
  }

  function failed(location, error) {
    const code = error.adapterCode || (missing(error) ? 'config-not-found' : 'config-unreadable')
    return {
      ...base(location),
      registered: error.registered === true,
      state: code.includes('conflict') || code === 'config-changed'
        ? 'conflict' : code === 'invalid-config' ? 'error' : 'unavailable',
      code,
    }
  }

  async function status(settings) {
    let location
    try {
      location = await locateConfig(environment)
      return (await inspect(location, settings)).result
    } catch (error) { return failed(location, error) }
  }

  async function ensureDirectory(directory) {
    try { await io.mkdir(directory, { mode: 0o700 }) }
    catch (error) { if (error.code !== 'EEXIST') throw error }
  }

  async function writeModule(location, settings) {
    const source = await readSource()
    // The module captures only the settings it can act on; the full plugin
    // settings carry fields the transform never reads.
    const generated = generateModule(source, snapshot(settings))
    const directory = path.join(path.dirname(location.configPath), MODULE_DIR)
    await ensureDirectory(directory)
    const file = path.join(directory, `turnfold-${hash(Buffer.from(generated, 'utf8'))}.mjs`)
    try { await io.writeFile(file, generated, { mode: 0o600, flag: 'wx' }) }
    catch (error) { if (error.code !== 'EEXIST') throw error }
    return { file, directory }
  }

  async function configure(settings, signal) {
    checkSignal(signal)
    const location = await locateConfig(environment)
    const { document, result, entry } = await inspect(location, settings)
    if (result.state === 'conflict') return { status: 409, body: result }
    // The standalone adapter retains its explicit configure API. Lifecycle
    // owners install a leased gate first, which this compatibility path never changes.
    const gateFile = path.join(path.dirname(location.configPath), '.turnfold-runtime.json')
    let gate = null
    try { gate = JSON.parse((await readRegular(gateFile)).text) } catch (error) { if (!missing(error)) throw error }
    if (gate === null || gate.unmanaged === true) {
      await io.writeFile(gateFile, JSON.stringify({ unmanaged: true, enabled: settings.enabled === true, leaseExpiresAt: Number.MAX_SAFE_INTEGER }),
        { flag: gate === null ? 'wx' : 'w', mode: 0o600 })
    }
    if (entry !== undefined && result.code === null) return { status: 200, body: result }
    checkSignal(signal)
    const { file, directory } = await writeModule(location, settings)
    const relative = `./${MODULE_DIR}/${path.basename(file)}`
    const entries = document.entries.filter(candidate => candidate.id !== ID && !modulePath(location, candidate))
    entries.push({ id: ID, module: relative, enabled: settings.enabled === true, priority: 1000 })
    const text = replaceEntries(document, entries)
    await writeConfig(location.configPath, text, document.text)
    pendingReload.add(location.configPath)
    return {
      status: 200,
      body: {
        ...base(location), state: 'restart-required', registered: true,
        canConfigure: true, canRemove: true, runtime: 'restart-required', moduleVerified: true,
        ...snapshot(settings), code: null,
      },
    }
  }

  async function remove(settings, signal) {
    checkSignal(signal)
    const location = await locateConfig(environment)
    const { document } = await inspect(location, settings)
    const matches = document.entries.filter(entry => entry.id === ID || modulePath(location, entry))
    if (matches.length === 0) return { status: 200, body: { ...base(location), state: 'unconfigured', canConfigure: true } }
    const entries = document.entries.filter(entry => !matches.includes(entry))
    const text = replaceEntries(document, entries)
    await writeConfig(location.configPath, text, document.text)
    pendingReload.add(location.configPath)
    return { status: 200, body: { ...base(location), state: 'unconfigured', canConfigure: true } }
  }

  async function writeConfig(file, text, expected) {
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
    try {
      await io.writeFile(temporary, text, { mode: 0o600, flag: 'wx' })
      for (let attempt = 0; ; attempt++) {
        if ((await readRegular(file)).text !== expected) throw failure('config-changed')
        try { await io.rename(temporary, file); break } catch (error) {
          if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 49) throw error
          await new Promise(resolve => setTimeout(resolve, 10))
        }
      }
    } finally { await io.unlink(temporary).catch(() => {}) }
  }

  return Object.freeze({
    async run(action, settings, { signal } = {}) {
      return serial(async () => {
        if (action === 'status') return { status: 200, body: await status(settings) }
        if (action === 'configure') {
          try {
            const { configPath } = await locateConfig(environment)
            return await (options.withLock ?? (op => withConfigLock(configPath, op)))(() => configure(settings, signal))
          }
          catch (error) {
            if (error.adapterCode === 'operation-cancelled') return { status: 499, body: base(null) }
            return { status: error.status || 500, body: failed(await locateConfig(environment).catch(() => undefined), error) }
          }
        }
        if (action === 'remove') {
          try {
            const { configPath } = await locateConfig(environment)
            return await (options.withLock ?? (op => withConfigLock(configPath, op)))(() => remove(settings, signal))
          }
          catch (error) {
            return { status: error.status || 500, body: failed(await locateConfig(environment).catch(() => undefined), error) }
          }
        }
        return { status: 400, body: base(null) }
      })
    },
    async dispose() { await queue.catch(() => {}) },
  })
}
