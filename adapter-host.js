/**
 * The billion-context adapter surface: a Fetch route and an agent tool.
 *
 * Both expose the same three operations, and neither can do more than register,
 * inspect, or remove this plugin's entry in bili's `egressTransforms`. Settings
 * always come from the Host's saved configuration, never from the request, so a
 * caller cannot smuggle a configuration into the file.
 */

import { readSettings } from './settings.js'
import { createBillionContextAdapter } from './adapters/billion-context.js'

export const ADAPTER_PATH = '/api/dsh-turn-fold/adapters/billion-context'
const ACTIONS = Object.freeze(['status', 'configure', 'remove'])
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

const empty = code => ({
  adapter: 'billion-context', state: 'error', registered: false,
  canConfigure: false, canRemove: false,
  configPath: null, configSource: 'default', runtime: 'unknown', moduleVerified: false,
  enabled: null, overhead: null, code,
})

const invalid = () => ({ status: 400, body: empty('invalid-action') })

/** The UI and the agent tool both call this. */
export function createAdapterService(config, adapter = createBillionContextAdapter(), options = {}) {
  const onStatus = options.onStatus
  return Object.freeze({
    async run(action, signal) {
      if (!ACTIONS.includes(action)) return invalid()
      try {
        const result = await adapter.run(action, readSettings(config), { signal })
        onStatus?.(result?.body)
        return result
      } catch {
        return { status: 500, body: empty('operation-failed') }
      }
    },
    async dispose() { await adapter.dispose() },
  })
}

const jsonResponse = result => Response.json(result.body, {
  status: result.status,
  headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
})

/** Exact Fetch routes are authenticated and owner-only by DSH's connection service. */
export function createAdapterRoute(service) {
  return {
    path: ADAPTER_PATH,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    async fetch(request) {
      if (request.method === 'GET') return jsonResponse(await service.run('status', request.signal))
      if (request.method !== 'POST') {
        return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } })
      }
      const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
      if (contentType !== 'application/json') return jsonResponse({ status: 415, body: empty('invalid-content-type') })
      let args
      try {
        const text = await request.text()
        if (text.length > 1024) return jsonResponse(invalid())
        args = JSON.parse(text)
      } catch { return jsonResponse(invalid()) }
      if (!isObject(args) || Object.keys(args).length !== 1 || !['configure', 'remove'].includes(args.action)) {
        return jsonResponse(invalid())
      }
      return jsonResponse(await service.run(args.action, request.signal))
    },
  }
}

const nullable = type => ({ oneOf: [{ type }, { type: 'null' }] })

export const ADAPTER_OUTPUT_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['status', 'body'],
  properties: {
    status: { type: 'integer' },
    body: {
      type: 'object', additionalProperties: false,
      required: ['adapter', 'state', 'registered', 'canConfigure', 'canRemove', 'configPath',
        'configSource', 'runtime', 'moduleVerified', 'enabled', 'overhead', 'code'],
      properties: {
        adapter: { type: 'string', enum: ['billion-context'] },
        state: { type: 'string', enum: ['unconfigured', 'configured', 'restart-required', 'conflict', 'unavailable', 'error'] },
        registered: { type: 'boolean' },
        canConfigure: { type: 'boolean' },
        canRemove: { type: 'boolean' },
        configPath: nullable('string'),
        configSource: { type: 'string', enum: ['environment', 'default'] },
        runtime: { type: 'string', enum: ['unknown', 'restart-required', 'observed'] },
        moduleVerified: { type: 'boolean' },
        enabled: nullable('boolean'),
        foldAtUnits: nullable('integer'),
        keepRecentUnits: nullable('integer'),
        foldCompletedReplay: nullable('boolean'),
        replayUpstreamOrigins: { type: 'array', items: { type: 'string' } },
        overhead: nullable('number'),
        code: nullable('string'),
      },
    },
  },
}

export function createAdapterTool(service) {
  return {
    name: 'turnfold_compressor',
    description: 'Read, configure, or remove TurnFold registration in the existing billion-context config on this Host. Configure uses saved TurnFold settings, synchronizes the runtime gate and reloads the compressor. Status reports runtime activation only after a successful reload. Remove keeps generated modules. Use writes only when the user asks.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['action'],
      properties: { action: { type: 'string', enum: [...ACTIONS] } },
    },
    output: {
      schema: ADAPTER_OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      if (!isObject(args) || Object.keys(args).length !== 1 || !ACTIONS.includes(args.action)) return invalid()
      return service.run(args.action, exec?.signal)
    },
  }
}
