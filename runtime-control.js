import * as fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import { createBillionContextAdapter, locateConfig, updateEgressText } from './adapters/billion-context.js'
import { atomicWrite, withConfigLock } from './config-lock.js'

export const COMPANION_ID = 'turnfold-legacy-coverage-recovery'
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const fault = code => Object.assign(new Error(code), { adapterCode: code })
const LEASE_MS = 45000
const WRAPPER_HEADER = '// TurnFold gated companion v1 '

export function profileOwnsRuntime(ctx, moduleUrl = import.meta.url, argv = process.argv) {
  try {
    const profile = ctx.get('profileContext')
    if (profile?.name !== 'desktop' || typeof profile.dir !== 'string' || typeof profile.home !== 'string'
      || !Array.isArray(profile.startedBundles) || !profile.startedBundles.includes('dsh-turn-fold')) return false
    const normalize = value => path.resolve(value).toLowerCase()
    if (normalize(profile.dir) !== normalize(path.join(profile.home, 'profiles', 'desktop'))) return false
    const desktopHost = argv.some(value => String(value).split(String.fromCharCode(92)).join('/').endsWith('/@deepseek-ai/dsh-desktop-host/lib/index.js'))
    if (!desktopHost || !argv.some(value => normalize(String(value)) === normalize(profile.dir))) return false
    return normalize(path.dirname(fileURLToPath(moduleUrl))) === normalize(path.join(profile.dir, 'node_modules', 'dsh-turn-fold'))
  } catch { return false }
}

function companionWrapper(original) {
  return `${WRAPPER_HEADER}${JSON.stringify({ original })}\n`
    + `import original from ${JSON.stringify('./' + original)}\n`
    + `import { readFile } from 'node:fs/promises'\n`
    + `export default Object.freeze({id:${JSON.stringify(COMPANION_ID)},async transform(ctx){\n`
    + `try{const gate=JSON.parse(await readFile(new URL('../.turnfold-runtime.json',import.meta.url),'utf8'));\n`
    + `if(gate.enabled!==true||gate.companionEnabled!==true||!Number.isFinite(gate.leaseExpiresAt)||!(gate.leaseExpiresAt>Date.now()))return undefined;\n`
    + `return await original.transform(ctx)}catch{return undefined}\n}})\n`
}

async function regular(file) {
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024) throw fault('unsafe-file')
  return fs.readFile(file, 'utf8')
}

// Only this exact companion and its content-addressed local module are managed.
async function gatedCompanion(configPath, entries) {
  const matches = entries.filter(e => e.id === COMPANION_ID)
  if (!matches.length) return null
  const entry = matches[0]
  if (matches.length !== 1 || Object.keys(entry).sort().join(',') !== 'enabled,id,module,priority'
    || entry.priority !== 990 || typeof entry.enabled !== 'boolean' || typeof entry.module !== 'string') throw fault('companion-conflict')
  const directory = path.join(path.dirname(configPath), '.turnfold')
  const module = path.resolve(path.dirname(configPath), entry.module)
  const dirStat = await fs.lstat(directory)
  if (path.dirname(module) !== directory || !dirStat.isDirectory() || dirStat.isSymbolicLink()) throw fault('companion-conflict')
  let original = path.basename(module)
  const source = await regular(module)
  if (/^legacy-gated-[a-f0-9]{64}\.mjs$/u.test(original)) {
    if (original !== `legacy-gated-${digest(source)}.mjs` || !source.startsWith(WRAPPER_HEADER)) throw fault('companion-conflict')
    original = JSON.parse(source.slice(WRAPPER_HEADER.length, source.indexOf('\n'))).original
    if (source !== companionWrapper(original)) throw fault('companion-conflict')
  }
  if (!/^legacy-coverage-[a-f0-9]{64}\.mjs$/u.test(original)) throw fault('companion-conflict')
  if (original !== `legacy-coverage-${digest(await regular(path.join(directory, original)))}.mjs`) throw fault('companion-conflict')
  const wrapper = companionWrapper(original)
  const name = `legacy-gated-${digest(wrapper)}.mjs`
  try { await fs.writeFile(path.join(directory, name), wrapper, { flag: 'wx', mode: 0o600 }) }
  catch (error) { if (error.code !== 'EEXIST') throw error; if (await regular(path.join(directory, name)) !== wrapper) throw fault('companion-conflict') }
  return { entry, module: `./.turnfold/${name}` }
}

export function createRuntimeController(options = {}) {
  const owner = options.ownerId ?? randomUUID()
  const startedAt = performance.timeOrigin + performance.now()
  const now = options.now ?? Date.now
  const authority = options.authority === true
  let claimed = false, disposed = false, queue = Promise.resolve(), lastSettings = null
  let state = { phase: 'inactive', desiredEnabled: false, egressEnabled: false, code: authority ? 'not-synced' : 'profile-not-owner' }
  let locationPromise, adapter
  const location = () => locationPromise ??= (options.configPath
    ? Promise.resolve({ configPath: path.resolve(options.configPath), configSource: 'environment' })
    : locateConfig(options))
  const serial = operation => { const result = queue.then(operation); queue = result.catch(() => {}); return result }
  const gatePath = file => path.join(path.dirname(file), '.turnfold-runtime.json')
  const readGate = async file => { try { return JSON.parse(await regular(gatePath(file))) } catch (e) { if (e.code === 'ENOENT') return null; throw e } }
  const saveGate = (file, gate) => atomicWrite(gatePath(file), JSON.stringify(gate) + '\n')
  const getAdapter = file => adapter ??= createBillionContextAdapter({
    ...options, env: { BILI_CONFIG_FILE: file }, withLock: operation => operation(),
  })
  const reload = options.reload ?? (async () => {
    const port = process.env.BILI_PORT ?? '18787'
    if (!/^\d{1,5}$/u.test(port) || +port < 1 || +port > 65535) throw fault('reload-address-invalid')
    const response = await fetch(`http://127.0.0.1:${port}/__bili/config/reload`, { method: 'POST', signal: AbortSignal.timeout(10000) })
    if (!response.ok) throw fault('reload-failed')
    const result = await response.json()
    if (result?.ok !== true || result.error) throw fault('reload-failed')
  })

  async function observedState() {
    await queue
    if (!claimed || state.phase !== 'synced') return { ...state }
    try {
      const { configPath } = await location()
      const gate = await readGate(configPath)
      if (gate?.owner !== owner) state = { ...state, phase: 'inactive', egressEnabled: false, code: 'owner-superseded' }
      else if (state.egressEnabled && !(gate.enabled && Number.isFinite(gate.leaseExpiresAt) && gate.leaseExpiresAt > now())) {
        state = { ...state, phase: 'error', egressEnabled: false, code: 'runtime-lease-expired' }
      }
    } catch { state = { ...state, phase: 'error', egressEnabled: false, code: 'runtime-gate-unreadable' } }
    return { ...state }
  }

  async function synchronize(settings, { register = true, remove = false, closing = false } = {}) {
    const desiredEnabled = !closing && !remove && settings.enabled === true && settings.placement !== 'off'
    if (!authority || (disposed && !closing)) return { ...state }
    lastSettings = settings
    state = { ...state, phase: 'syncing', desiredEnabled, code: null }
    try {
      const { configPath } = await location()
      return await withConfigLock(configPath, async () => {
        const gate = await readGate(configPath)
        if ((claimed && gate?.owner !== owner) || (!claimed && gate?.startedAt > startedAt)) {
          state = { phase: 'inactive', desiredEnabled, egressEnabled: false, code: 'owner-superseded' }
          return { ...state }
        }
        if (closing && !claimed) return { ...state }
        // Validate the existing config before creating a gate in this directory.
        const initial = JSON.parse((await regular(configPath)).replace(/^\uFEFF/u, ''))
        if (!initial || typeof initial !== 'object' || Array.isArray(initial)
          || (initial.egressTransforms !== undefined && !Array.isArray(initial.egressTransforms))) throw fault('invalid-config')
        const entries = initial.egressTransforms ?? []
        const oldCompanion = entries.find(e => e.id === COMPANION_ID)
        const companionEnabled = gate?.companionEnabled ?? oldCompanion?.enabled === true
        const nextGate = { version: 1, owner, startedAt, enabled: false, companionEnabled, leaseExpiresAt: 0 }
        await saveGate(configPath, nextGate)
        claimed = true
        const existing = entries.some(e => e.id === 'turnfold')
        const raw = getAdapter(configPath)
        let registration = await raw.run('status', settings)
        if (existing || (!closing && register && settings.autoRegister !== false)) {
          registration = await raw.run(remove ? 'remove' : 'configure', { ...settings, enabled: desiredEnabled })
          if (registration.status !== 200) throw fault(registration.body.code ?? 'registration-failed')
        } else if (registration.body.state === 'conflict') throw fault(registration.body.code ?? 'registration-conflict')
        const currentText = await regular(configPath)
        const current = JSON.parse(currentText.replace(/^\uFEFF/u, ''))
        const currentEntries = current.egressTransforms ?? []
        const companion = await gatedCompanion(configPath, currentEntries)
        if (companion) {
          const updated = currentEntries.map(e => e === companion.entry
            ? { ...e, module: companion.module, enabled: desiredEnabled && companionEnabled } : e)
          const text = updateEgressText(currentText, updated)
          if (text !== currentText) await atomicWrite(configPath, text, currentText)
        }
        // Reload even when the disk is unchanged: a prior reload may have failed.
        await reload({ configPath })
        const egressEnabled = desiredEnabled && registration.body.registered === true && !remove
        await saveGate(configPath, { ...nextGate, enabled: egressEnabled, leaseExpiresAt: egressEnabled ? now() + LEASE_MS : 0 })
        state = { phase: 'synced', desiredEnabled, egressEnabled, registered: registration.body.registered === true && !remove, code: null, reloadedAt: now() }
        return { ...state }
      })
    } catch (error) {
      state = { phase: 'error', desiredEnabled, egressEnabled: false, code: error.adapterCode ?? (error.code === 'ENOENT' ? 'config-not-found' : 'runtime-sync-failed') }
      return { ...state }
    }
  }

  return Object.freeze({
    sync(settings, options) { return serial(() => synchronize(settings, options)) },
    snapshot() { return { ...state } },
    settled: observedState,
    async heartbeat() {
      return serial(async () => {
        if (disposed || !claimed || state.phase !== 'synced' || !state.egressEnabled) return
        const { configPath } = await location()
        await withConfigLock(configPath, async () => {
          const gate = await readGate(configPath)
          if (gate?.owner === owner && gate.enabled) await saveGate(configPath, { ...gate, leaseExpiresAt: now() + LEASE_MS })
          else state = { ...state, phase: 'inactive', egressEnabled: false, code: 'owner-superseded' }
        })
      })
    },
    async run(action, settings, { signal } = {}) {
      if (signal?.aborted) return { status: 499, body: {} }
      if (!authority && action !== 'status') {
        const { configPath } = await location()
        const result = await getAdapter(configPath).run('status', settings)
        return { status: 403, body: { ...result.body, state: 'unavailable', runtime: 'unknown', code: 'profile-not-owner' } }
      }
      if (action !== 'status') await serial(() => synchronize(settings, { register: true, remove: action === 'remove' }))
      else await observedState()
      const { configPath } = await location()
      const result = await getAdapter(configPath).run('status', { ...settings, enabled: state.desiredEnabled })
      if (state.phase === 'synced' && result.body.code === null) Object.assign(result.body, { state: result.body.registered ? 'configured' : 'unconfigured', runtime: 'observed', code: null })
      else if (state.phase === 'error') Object.assign(result.body, { state: 'error', runtime: 'unknown', code: state.code })
      return { status: state.phase === 'error' ? 503 : result.status, body: result.body }
    },
    async dispose() {
      if (disposed) return queue
      disposed = true
      return serial(() => lastSettings ? synchronize(lastSettings, { register: false, closing: true }) : undefined)
    },
  })
}
