import { CONSENT_BACKEND_URL } from '@/lib/consent/constants'
import {
  isPayloadSizeLimitError,
  readResponseToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'

/**
 * The public website (`simstudioai/site`) is a separately deployed static service. The platform
 * keeps `/`, and answers an anonymous visitor there with the website's homepage, fetched privately
 * from `LANDING_INTERNAL_ORIGIN`. The fetch forwards nothing from the visitor's request and accepts
 * only a small, prompt, cookie-free HTML page: anything else is refused, and the caller serves its
 * fallback instead.
 */

/** Bounds on the homepage fetch; the website's homepage is a few hundred kilobytes. */
export interface HomepageFetchLimits {
  /** Deadline for the whole exchange: connecting, the response headers and the body. */
  timeoutMs: number
  /** Largest body accepted. */
  maxBytes: number
}

export const HOMEPAGE_FETCH_LIMITS: HomepageFetchLimits = {
  timeoutMs: 5_000,
  maxBytes: 2 * 1024 * 1024,
}

/**
 * The website's default page policy (its `deploy/nginx.conf`), used when the upstream response
 * carries none: same-origin script, style, images and fonts, and the consent service the cookie
 * banner calls.
 */
export const HOMEPAGE_DEFAULT_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "media-src 'self'",
  "font-src 'self'",
  `connect-src ${CONSENT_BACKEND_URL}`,
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ')

export type HomepageFetchFailure =
  | 'invalid_origin'
  | 'unreachable'
  | 'timeout'
  | 'redirect'
  | 'bad_status'
  | 'not_html'
  | 'sets_cookie'
  | 'too_large'

export type HomepageFetchResult =
  | { ok: true; html: Buffer; contentSecurityPolicy: string }
  | { ok: false; reason: HomepageFetchFailure }

/**
 * Parses the configured origin. Only a bare `http(s)://host[:port]` is accepted, so the request
 * can never carry credentials, a path or a query from configuration.
 */
function parseOrigin(configured: string): URL | null {
  let origin: URL
  try {
    origin = new URL(configured)
  } catch {
    return null
  }
  if (origin.protocol !== 'http:' && origin.protocol !== 'https:') return null
  if (origin.username || origin.password) return null
  if (origin.pathname !== '/' || origin.search || origin.hash) return null
  return origin
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

/**
 * Fetches the website's homepage from its private origin. The request is built here, not copied
 * from the visitor's: no cookie, authorization or forwarding header can reach the website, and no
 * upstream header but the page policy reaches the visitor.
 */
export async function fetchWebsiteHomepage(
  configuredOrigin: string,
  limits: HomepageFetchLimits = HOMEPAGE_FETCH_LIMITS
): Promise<HomepageFetchResult> {
  const origin = parseOrigin(configuredOrigin)
  if (!origin) return { ok: false, reason: 'invalid_origin' }

  const signal = AbortSignal.timeout(limits.timeoutMs)
  let response: Response
  try {
    response = await fetch(new URL('/', origin), {
      method: 'GET',
      redirect: 'manual',
      cache: 'no-store',
      headers: { Accept: 'text/html' },
      signal,
    })
  } catch (error) {
    return { ok: false, reason: isTimeout(error) ? 'timeout' : 'unreachable' }
  }

  const refuse = async (reason: HomepageFetchFailure): Promise<HomepageFetchResult> => {
    await response.body?.cancel().catch(() => {})
    return { ok: false, reason }
  }

  if (response.status >= 300 && response.status < 400) return refuse('redirect')
  if (response.status !== 200) return refuse('bad_status')
  const mediaType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (mediaType !== 'text/html') return refuse('not_html')
  if (response.headers.has('set-cookie')) return refuse('sets_cookie')

  let html: Buffer
  try {
    html = await readResponseToBufferWithLimit(response, {
      maxBytes: limits.maxBytes,
      label: 'Website homepage',
    })
  } catch (error) {
    if (isPayloadSizeLimitError(error)) return { ok: false, reason: 'too_large' }
    await response.body?.cancel().catch(() => {})
    // The request's deadline also aborts its body stream, so a stalled body ends here.
    return { ok: false, reason: isTimeout(error) || signal.aborted ? 'timeout' : 'unreachable' }
  }

  return {
    ok: true,
    html,
    contentSecurityPolicy: response.headers.get('content-security-policy') || HOMEPAGE_DEFAULT_CSP,
  }
}
