/**
 * Compressor detection.
 *
 * Which compressors are live decides where the fold may happen, so detection
 * must be positive-only: an unproven compressor is treated as absent, never as
 * present, because a false "present" silently disables a working fold while a
 * false "absent" can corrupt an anchor set. Every probe below therefore asks a
 * question whose answer proves existence, and the caller decides what an
 * unknown answer means.
 *
 * bili (billion-context) leaves three independent traces, and any one of them
 * is enough:
 *
 *  1. `globalThis.__BILI_DSH_COMPACTION_VERDICT__` — set by its load-time
 *     compaction overlay once it has latched on this DSH build.
 *  2. `Symbol.for('billion-context.native-fetch-intercept')` — set when its
 *     native fetch intercept is installed.
 *  3. A `turnfold` entry in its `egressTransforms` configuration, which is the
 *     registration this plugin itself writes.
 */

const BILI_VERDICT = '__BILI_DSH_COMPACTION_VERDICT__'
const BILI_INTERCEPT = Symbol.for('billion-context.native-fetch-intercept')
const BILI_STATE = Symbol.for('billion-context.native-intercept-state')

/** A `ctx.compaction`-shaped service, proving the internal compressor is mounted. */
export function hasInternalCompaction(ctx) {
  try {
    const service = ctx?.compaction
    return service !== undefined && service !== null
  } catch { return false }
}

/** Whether bili's runtime markers are present in this process. */
export function hasBiliRuntime(scope = globalThis) {
  try {
    if (scope[BILI_VERDICT] === 'active') return true
    if (Object.hasOwn(scope, BILI_INTERCEPT)) return true
    if (Object.hasOwn(scope, BILI_STATE)) return true
    return false
  } catch { return false }
}

/**
 * Snapshot what is live right now.
 *
 * `egressRegistered` is passed in rather than read here: the adapter that owns
 * that knowledge is asynchronous, and detection must stay synchronous so a
 * request's placement is pinned before any await.
 */
export function detectCompressors(ctx, options = {}) {
  const internal = options.internal ?? hasInternalCompaction(ctx)
  const runtime = options.biliRuntime ?? hasBiliRuntime(options.scope)
  const registered = options.egressRegistered === true
  return Object.freeze({
    internal,
    bili: runtime || registered,
    biliRuntime: runtime,
    biliRegistered: registered,
  })
}
