/**
 * Protocol dispatch.
 *
 * `normalize` → `pinUserEdges` → `planFold` → `denormalize` is the only path a
 * caller takes. Every adapter must round-trip losslessly: an item it cannot
 * express is marked `opaque` and left alone, never silently rewritten.
 */

import * as core from './core.js'
import * as responses from './responses.js'
import * as anthropic from './anthropic.js'

export const PROTOCOLS = Object.freeze(['core', 'responses', 'anthropic'])

const adapters = { core, responses, anthropic }

/** Adapter for a protocol name, or `null` when the protocol is unknown. */
export function adapterFor(protocol) {
  return Object.hasOwn(adapters, protocol) ? adapters[protocol] : null
}

/**
 * Convert a wire value into normalized items.
 *
 * @returns {{ items: object[], adapter: object } | null} null when unsupported
 */
export function normalize(protocol, value, options = {}) {
  const adapter = adapterFor(protocol)
  if (adapter === null) return null
  const items = adapter.normalize(value, options)
  return Array.isArray(items) ? { items, adapter } : null
}

/** Rebuild the wire value from normalized items. */
export function denormalize(adapter, items) {
  return adapter.denormalize(items)
}

export { core, responses, anthropic }
