/**
 * Diagnostics.
 *
 * Bounded, in-memory, content-free. Every record names what happened (which
 * placement, how many units, which rejection) and never carries message text,
 * tool arguments, error bodies, or credentials — a diagnostics buffer that
 * quotes the conversation is a second copy of the conversation.
 */

const KINDS = Object.freeze(['requests', 'folds', 'retries', 'limitErrors', 'failed', 'recoveries', 'registration'])
const CAP = 40

export function createDiagnostics(options = {}) {
  const records = []
  let sequence = 0
  const enabled = () => options.enabled?.() !== false

  return Object.freeze({
    /** Record one event. `fields` must stay numeric or enumerated. */
    record(kind, fields = {}) {
      if (!enabled() || !KINDS.includes(kind)) return
      sequence += 1
      records.push(Object.freeze({
        seq: sequence,
        at: Date.now(),
        kind,
        ...sanitize(fields),
      }))
      if (records.length > CAP) records.splice(0, records.length - CAP)
    },
    /** A copy of the buffer, newest last. */
    snapshot() {
      return records.map(record => ({ ...record }))
    },
    /** Counters per kind, for the status route. */
    counts() {
      const out = Object.fromEntries(KINDS.map(kind => [kind, 0]))
      for (const record of records) out[record.kind] += 1
      return out
    },
    dispose() { records.length = 0 },
  })
}

/** Keep only short scalars: a number, a boolean, or a short enumerated string. */
function sanitize(fields) {
  const out = {}
  for (const [key, value] of Object.entries(fields)) {
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value
    else if (typeof value === 'boolean') out[key] = value
    else if (typeof value === 'string' && value.length <= 48) out[key] = value
  }
  return out
}

export { KINDS as DIAGNOSTIC_KINDS, CAP as DIAGNOSTIC_CAP }
