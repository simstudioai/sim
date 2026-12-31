/**
 * The limits Next.js puts on a request body that passes through `apps/sim/proxy.ts`. Next.js buffers
 * such a body and cuts it off past `experimental.proxyClientMaxBodySize`, and since 16.5 it rewrites
 * `content-length` to the bytes it kept, so a route can no longer see that the body was cut off. The
 * proxy passes the length the client declared on under {@link DECLARED_BODY_LENGTH_HEADER}, removing
 * any copy a client sent, so a route can still refuse the body as too large.
 */

/** Next.js's `experimental.proxyClientMaxBodySize` default: the most of a body a proxied route receives. */
export const PROXY_CLIENT_MAX_BODY_BYTES = 10 * 1024 * 1024

/** The length a client declared for a body past {@link PROXY_CLIENT_MAX_BODY_BYTES}, set only by the proxy. */
export const DECLARED_BODY_LENGTH_HEADER = 'x-sim-declared-body-length'

type HeaderReader = { get(name: string): string | null } | undefined

function parseLength(headers: HeaderReader, name: string): number | null {
  const rawLength = headers?.get(name)
  if (!rawLength) return null
  const parsed = Number.parseInt(rawLength, 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

/** `content-length` alone: what a response from another server says its body is. */
export function contentLength(headers: HeaderReader): number | null {
  return parseLength(headers, 'content-length')
}

/**
 * The larger of `content-length` and the declared length the proxy forwarded, or null without
 * either. A body limit reads this, so the forwarded length can only make it stricter.
 */
export function declaredBodyLength(headers: HeaderReader): number | null {
  const lengths = [contentLength(headers), parseLength(headers, DECLARED_BODY_LENGTH_HEADER)]
  const known = lengths.filter((length) => length !== null)
  return known.length > 0 ? Math.max(...known) : null
}
