/** Explicit HTTP(S) origins, without credentials, paths, queries or fragments. */
export function normalizeUpstreamOrigins(values) {
  if (!Array.isArray(values)) return []
  const origins = []
  for (const value of values) {
    if (typeof value !== 'string') continue
    try {
      const url = new URL(value.trim())
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password
        || url.pathname !== '/' || url.search || url.hash) continue
      if (!origins.includes(url.origin)) origins.push(url.origin)
    } catch { /* Invalid entries never grant replay archival. */ }
  }
  return origins
}
