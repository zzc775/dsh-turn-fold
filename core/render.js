/**
 * Compact renderings.
 *
 * An archive fragment is plain text, so it pays no protocol scaffolding: the
 * per-item `{"type":…,"role":…,"content":[…]}` envelope is dropped and only the
 * model-visible characters survive. That is what makes a fold actually shrink
 * the payload — JSON-of-JSON grows it, because the envelope is paid once per
 * item and then paid again as escaped quotes when the fragment is embedded.
 *
 * The rendering is deliberately plain: a role label, then the content. It is
 * archival data the model reads, not something a parser will ever see again.
 */

/** One rendered line: `label: text`, or just `label:` when empty. */
export function line(label, text) {
  const body = typeof text === 'string' ? text : ''
  return body.length === 0 ? `${label}:` : `${label}: ${body}`
}

/** Collapse a content value into its readable text. */
export function flatten(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(flatten).join('')
  if (value === null || typeof value !== 'object') return ''
  if (typeof value.text === 'string') return value.text
  if (typeof value.thinking === 'string') return value.thinking
  if (typeof value.refusal === 'string') return value.refusal
  if (typeof value.content === 'string') return value.content
  if (Array.isArray(value.content)) return value.content.map(flatten).join('')
  if (typeof value.output === 'string') return value.output
  if (Array.isArray(value.output)) return value.output.map(flatten).join('')
  return ''
}
