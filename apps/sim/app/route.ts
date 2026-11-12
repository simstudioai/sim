import { createLogger } from '@sim/logger'
import { getEnv } from '@/lib/core/config/env'
import { isHosted } from '@/lib/core/config/env-flags'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'

export const dynamic = 'force-dynamic'

const logger = createLogger('PublicHomepage')
const MAX_HTML_BYTES = 2 * 1024 * 1024
const HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'private, no-store',
  Vary: 'Cookie',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
} as const

/** The operator-configured origin of the public website service, or null when unusable. */
function landingOrigin(): URL | null {
  const configured = getEnv('LANDING_INTERNAL_ORIGIN')
  if (!configured) return null
  const origin = new URL(configured)
  const plainOrigin =
    ['http:', 'https:'].includes(origin.protocol) &&
    !origin.username &&
    !origin.password &&
    origin.pathname === '/' &&
    !origin.search &&
    !origin.hash
  return plainOrigin ? origin : null
}

/**
 * `/` for a signed-out visitor. The proxy already sent signed-in visitors to the app and
 * self-hosted visitors to sign-in; here hosted visitors get the public website's static
 * homepage, fetched from its private origin with no request data forwarded.
 */
export const GET = withRouteHandler(async () => {
  if (!isHosted) {
    return new Response(null, { status: 307, headers: { ...HEADERS, Location: '/login' } })
  }
  try {
    const origin = landingOrigin()
    if (!origin) throw new Error('Missing or invalid landing origin')
    // boundary-raw-fetch: fixed operator-configured private origin; returns static HTML and never forwards credentials.
    const upstream = await fetch(new URL('/', origin), {
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(5000),
      headers: { Accept: 'text/html' },
    })
    const contentType = upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (upstream.status !== 200 || contentType !== 'text/html' || !upstream.body) {
      await upstream.body?.cancel()
      throw new Error('Invalid landing response')
    }
    const reader = upstream.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        size += chunk.value.byteLength
        if (size > MAX_HTML_BYTES) throw new Error('Landing response exceeds limit')
        chunks.push(chunk.value)
      }
    } finally {
      await reader.cancel()
    }
    return new Response(Buffer.concat(chunks), { headers: HEADERS })
  } catch {
    logger.warn('Public homepage unavailable')
    return new Response(
      '<!doctype html><title>Temporarily unavailable</title><p>Please try again later.</p><a href="/login">Sign in</a>',
      { status: 503, headers: { ...HEADERS, 'Retry-After': '60', 'X-Robots-Tag': 'noindex' } }
    )
  }
})
