/**
 * Automatic billion-context registration.
 *
 * The egress placement only works if bili knows about this plugin, and bili
 * only learns that from an `egressTransforms` entry. Requiring the user to find
 * a settings page and press a button before the plugin does anything is how a
 * correct install ends up silently inert — the failure looks identical to "the
 * plugin does not work".
 *
 * So registration is attempted automatically, but only when it is unambiguous:
 *
 *  - bili must actually be running (a config file exists and a runtime marker is
 *    present). Writing an entry into a config nobody reads would be noise.
 *  - our own entry must be absent, or present and already ours. A foreign entry
 *    that merely claims our id is a conflict for a human to resolve, never
 *    something to overwrite.
 *
 * Anything else is reported through diagnostics and the status route rather than
 * retried forever. This module never throws: a failure here must not stop the
 * plugin from folding in the stream placement.
 *
 * ## Why the caller retries
 *
 * bili is launched by the host, and the two start concurrently. On a real boot
 * DSH came up **four seconds before** bili, so the load-time probe ran while no
 * bili runtime marker existed yet and reported "compressor absent". A single
 * one-shot probe therefore turns a startup race into a permanently unregistered
 * plugin. The caller keeps probing (bounded, with backoff) until the answer is
 * stable, and a request that needs the egress placement can also trigger one
 * opportunistic re-probe.
 */

import { createBillionContextAdapter } from './adapters/billion-context.js'

export const AUTO_REASONS = Object.freeze({
  REGISTERED: 'registered',
  PRESENT: 'already-registered',
  BILI_ABSENT: 'compressor-absent',
  CONFLICT: 'conflict',
  FAILED: 'failed',
  DISABLED: 'auto-register-disabled',
})

/** Reasons that will never change without a restart or a human edit. */
const TERMINAL = new Set([AUTO_REASONS.DISABLED, AUTO_REASONS.CONFLICT, AUTO_REASONS.REGISTERED, AUTO_REASONS.PRESENT])

/** Whether a outcome can still improve by probing again. */
export function retryable(outcome) {
  return !TERMINAL.has(outcome?.reason)
}

/**
 * Attempt one registration.
 *
 * @param {object} settings resolved settings snapshot
 * @param {object} compressors current detection snapshot
 * @param {object} [options]
 * @param {object} [options.adapter] injectable for tests
 * @returns {Promise<{ registered: boolean, reason: string, code?: string, configPath?: string }>}
 */
export async function ensureRegistered(settings, compressors, options = {}) {
  if (settings?.autoRegister !== true) return { registered: false, reason: AUTO_REASONS.DISABLED }
  // No running compressor means nobody would read the entry.
  if (compressors?.bili !== true) return { registered: false, reason: AUTO_REASONS.BILI_ABSENT }

  const adapter = options.adapter ?? createBillionContextAdapter()
  try {
    const status = await adapter.run('status', settings)
    const body = status?.body ?? {}

    if (body.registered === true && body.moduleVerified === true) {
      // Settings or source drift requires a rewrite of the verified managed
      // entry. An old source must never be accepted just because settings match.
      if (body.code === null && body.enabled === settings.enabled) {
        return { registered: true, reason: AUTO_REASONS.PRESENT, configPath: body.configPath ?? undefined }
      }
    }
    // A conflict is a human decision: a module we did not write, a foreign
    // entry claiming our id, or an unreadable file.
    if (body.state === 'conflict' || (body.registered === true && body.moduleVerified === false)) {
      return { registered: false, reason: AUTO_REASONS.CONFLICT, code: body.code ?? undefined, configPath: body.configPath ?? undefined }
    }

    const configured = await adapter.run('configure', settings)
    const result = configured?.body ?? {}
    if (configured?.status === 200 && result.registered === true) {
      return { registered: true, reason: AUTO_REASONS.REGISTERED, configPath: result.configPath ?? undefined }
    }
    return {
      registered: false,
      reason: result.state === 'conflict' ? AUTO_REASONS.CONFLICT : AUTO_REASONS.FAILED,
      code: result.code ?? undefined,
      configPath: result.configPath ?? undefined,
    }
  } catch {
    return { registered: false, reason: AUTO_REASONS.FAILED }
  } finally {
    await adapter.dispose?.().catch?.(() => {})
  }
}

/** Whether a registration outcome means the egress placement can be used. */
export function registrationUsable(outcome) {
  return outcome?.registered === true
}
