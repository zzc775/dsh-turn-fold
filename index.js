/**
 * TurnFold — per-request turn-cost folding.
 *
 * Folds completed conversation chains into stable original-text archive
 * fragments, once per request, in memory. It never summarizes, never writes the
 * session log, and never produces a compaction checkpoint.
 *
 * Two decisions, both explicit and both visible in the settings form:
 *
 *  1. **Whether** this request is folded: the provider must be selected, and
 *     the history must carry at least `foldAtUnits` model turns.
 *  2. **Where** it is folded: the end of whichever compressor pipeline is live.
 *     `policy.js` decides that; `placement/stream.js` and
 *     `placement/egress.js` implement the two positions.
 */

import z from '@deepseek-ai/schemastery'

import { guardStream, APPLIED, countTurns } from './placement/stream.js'
import { readSettings, PLACEMENT_CHOICES, providerSelected } from './settings.js'
import { detectCompressors } from './detect.js'
import { choosePlacement } from './policy.js'
import { createDiagnostics } from './diagnostics.js'
import { registrationUsable, retryable, AUTO_REASONS } from './autoregister.js'
import { createAdapterRoute, createAdapterTool, createAdapterService } from './adapter-host.js'
import { createRuntimeController, profileOwnsRuntime } from './runtime-control.js'

export const VERSION = '2.7.0'
export const name = 'turn-fold'
export const inject = ['llm']

/**
 * Startup probe schedule.
 *
 * bili is launched by the same host and can come up a few seconds *after* this
 * plugin, so a single load-time probe races the compressor and can leave the
 * plugin permanently unregistered. These delays keep watching for a late bili
 * without spinning: five attempts spanning about a minute.
 */
const PROBE_DELAYS_MS = Object.freeze([0, 2000, 5000, 12000, 30000])

export const Config = z.object({
  enabled: z.boolean().default(true)
    .description('启用 TurnFold 轮次折叠。').volatile(),
  providers: z.array(z.string()).default([])
    .description('需要折叠的供应商 ID；留空表示全部供应商。').volatile(),
  foldAtUnits: z.number().min(8).max(95).step(1).default(60)
    .description('会话轮次达到该值后才折叠。').volatile(),
  keepRecentUnits: z.number().min(0).max(500).step(1).default(12)
    .description('始终原样保留的近期轮数；只折叠比它更早的历史。').volatile(),
  foldCompletedReplay: z.boolean().default(false)
    .description('egress 归档旧回合可见原文，停止回放其加密推理；近期回合仍原样保留。').volatile(),
  replayUpstreamOrigins: z.array(z.string()).default([])
    .description('允许归档旧推理回放的 HTTP(S) 上游 origin；默认空列表不启用回放归档。').volatile(),
  placement: z.union(['', ...PLACEMENT_CHOICES.filter(Boolean)]).default('')
    .description('折叠位点；空值按当前压缩器自动选择，bili 活跃时走 egress。').volatile(),
  overhead: z.number().min(0).max(1).step(0.01).default(0.02)
    .description('允许的体积膨胀上限；折叠后超出即放弃。').volatile(),
  retryOnLimitError: z.boolean().default(true)
    .description('仅在 stream 位点：遇到可改善的轮次限制错误时加深折叠再试。').volatile(),
  maxLimitRetries: z.number().min(0).max(5).step(1).default(2)
    .description('同一请求额外重试次数。').volatile(),
  autoRegister: z.boolean().default(true)
    .description('自动把本插件注册到外部压缩器（billion-context）的 egress 管线。').volatile(),
  diagnostics: z.boolean().default(true)
    .description('保留最多 40 条内存诊断，仅含计数与枚举，不含正文。').volatile(),
})

export function apply(ctx, config, { runtime: runtimeOptions } = {}) {
  const diagnostics = createDiagnostics({ enabled: () => readSettings(config).diagnostics })
  ctx.effect(() => () => diagnostics.dispose(), 'turn-fold: diagnostics')

  // Registration state is captured here because placement must stay synchronous.
  // `null` means "not probed yet": until a probe returns, the egress placement
  // is not assumed to work, so a request falls back to the stream placement.
  let registration = null
  let probing = null
  const timers = []
  let stopped = false
  const runtime = createRuntimeController({ authority: profileOwnsRuntime(ctx), ...runtimeOptions })

  const probeRegistration = (force = false) => {
    if (stopped) return Promise.resolve(registration)
    if (probing !== null && !force) return probing
    const settings = readSettings(config)
    const compressors = detectCompressors(ctx, { egressRegistered: registrationUsable(registration) })
    const task = runtime.sync(settings, { register: settings.autoRegister && compressors.bili })
      .then(state => {
        const outcome = {
          registered: state.phase === 'synced' && state.registered === true,
          reason: state.phase === 'synced' ? AUTO_REASONS.PRESENT
            : state.phase === 'inactive' ? AUTO_REASONS.DISABLED : AUTO_REASONS.FAILED,
          code: state.code ?? undefined,
        }
        registration = outcome
        diagnostics.record('registration', {
          registered: outcome.registered === true,
          reason: outcome.reason,
          code: outcome.code,
        })
        return outcome
      })
      .catch(() => {
        registration = { registered: false, reason: AUTO_REASONS.FAILED }
        return registration
      })
      .finally(() => { if (probing === task) probing = null })
    probing = task
    return probing
  }

  const adapters = createAdapterService(config, runtime, {
    onStatus(status) {
      if (status === undefined) return
      registration = status.registered === true && status.runtime === 'observed'
        ? { registered: true, reason: AUTO_REASONS.PRESENT }
        : { registered: false, reason: AUTO_REASONS.FAILED }
    },
  })
  ctx.effect(() => () => adapters.dispose(), 'turn-fold: compressor adapter')

  // Volatile fields commit without restarting this plugin. Observe the loader's
  // actual commit event, rather than waiting for the next model request.
  ctx.on('loader/volatile-update', () => probeRegistration(true))
  const heartbeat = setInterval(() => {
    if (stopped) return
    if (runtime.snapshot().phase === 'error') probeRegistration(true).catch(() => {})
    else runtime.heartbeat().catch(() => {})
  }, 10000)
  heartbeat.unref?.()
  ctx.effect(() => () => { stopped = true; clearInterval(heartbeat) }, 'turn-fold: runtime heartbeat')

  /** The decision for one request, and why. */
  const decide = provider => {
    const settings = readSettings(config)
    const compressors = detectCompressors(ctx, { egressRegistered: registrationUsable(registration) })
    return { settings, compressors, ...choosePlacement(settings, compressors, provider) }
  }

  /**
   * Keep watching for a compressor that is still starting up.
   *
   * Each attempt stops the schedule as soon as the outcome stops being
   * retryable: registered, already present, a conflict, or auto-register off.
   */
  const scheduleProbe = index => {
    if (index >= PROBE_DELAYS_MS.length) return
    const timer = setTimeout(() => {
      probeRegistration()
        .then(outcome => { if (retryable(outcome)) scheduleProbe(index + 1) })
        .catch(() => {})
    }, PROBE_DELAYS_MS[index])
    timer.unref?.()
    timers.push(timer)
  }
  ctx.effect(() => () => { for (const timer of timers) clearTimeout(timer); timers.length = 0 }, 'turn-fold: probe timers')

  ctx.on('llm/stream', (options, next) => {
    if (!options || options[APPLIED] === true) return next()
    const settings = readSettings(config)
    if (settings.enabled !== true) return next()

    // Provider allow-list: an empty list means every provider.
    if (!providerSelected(settings, options.provider)) return next()

    // An auxiliary compaction request builds a summary; folding it would change
    // what the summary is allowed to see.
    if (options.purpose === 'compaction') return next()

    const { placement, reason } = decide(options.provider)
    const units = countTurns(options.messages)

    diagnostics.record('requests', { placement, reason, units })
    if (placement === 'off') return next()

    if (placement === 'egress') {
      if (registrationUsable(registration)) return next()
      // The compressor may have finished starting since the last probe.
      probeRegistration().catch(() => {})
      // Never rewrite the history bili uses to locate its anchors. A missing
      // egress registration needs repair at that boundary, not a stream fold.
      diagnostics.record('failed', { placement, reason: 'egress-unavailable', units })
      return next()
    }

    // Even below the proactive threshold the guard must observe a failure: the
    // upstream's turn accounting can differ from our local history count.
    return guardStream(
      { llm: ctx.llm },
      settings,
      options,
      next,
      (kind, fields) => diagnostics.record(kind, fields),
    )
  }, { global: true })

  ctx.inject(['connection'], scope => {
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/dsh-turn-fold/status',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => {
        const runtimeControl = await runtime.settled()
        const settings = readSettings(config)
        const compressors = detectCompressors(ctx, { egressRegistered: registrationUsable(registration) })
        const { placement, reason } = choosePlacement(settings, compressors)
        let providers = []
        try {
          providers = ctx.llm.listProviders().map(provider => ({
            id: provider.id,
            name: provider.name,
            selected: providerSelected(settings, provider.id),
          }))
        } catch { providers = [] }
        return Response.json({
          version: VERSION,
          settings,
          providers,
          compressors,
          placement,
          reason,
          registration,
          runtimeControl,
          counts: diagnostics.counts(),
          recent: diagnostics.snapshot().slice(-12),
        }, { headers: { 'Cache-Control': 'no-store' } })
      },
    }), 'turn-fold: status route')

    scope.effect(() => scope.connection.fetch.register(createAdapterRoute(adapters)), 'turn-fold: adapter route')
  })

  ctx.inject(['tools'], scope => {
    scope.effect(() => scope.tools.register(createAdapterTool(adapters)), 'turn-fold: adapter tool')
  })

  // Probe on load, then keep watching for a compressor that starts later.
  scheduleProbe(0)

  ctx.logger.info(`TurnFold ${VERSION} loaded; original-text folding, no summarization`)
}
