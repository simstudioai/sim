import { SIM_SITE_URL } from '@sim/utils/site'
import {
  isPayloadSizeLimitError,
  readResponseToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import { isTimeout, parseOrigin } from '@/lib/website/homepage'

/**
 * The public website's answer for a path the platform has no page for, fetched privately from
 * `LANDING_INTERNAL_ORIGIN`: its 404 page, a redirect, or (when the load balancer does not yet
 * route one of its paths to it) the page itself. The request is built here: nothing from the
 * visitor's request but the path and query reaches the website, and only a fixed set of the
 * website's headers reaches the visitor.
 */

interface WebsitePageFetchLimits {
  /** Deadline for the whole exchange: connecting, the response headers and the body. */
  timeoutMs: number
  /** Largest body accepted. */
  maxBytes: number
}

const WEBSITE_PAGE_FETCH_LIMITS: WebsitePageFetchLimits = {
  timeoutMs: 3_000,
  maxBytes: 2 * 1024 * 1024,
}

/** Longest path and query passed on; anything longer is a probe, not a mistyped address. */
const MAX_TARGET_LENGTH = 2_048

/**
 * How long an unreachable website answers for itself, so random-path traffic while the website is
 * down does not wait out the deadline on every request.
 */
const UNAVAILABLE_HOLD_MS = 10_000

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
/** The answers a missing platform path can take; any other status is the website failing. */
const PASSED_STATUSES = new Set([200, 404, 410, ...REDIRECT_STATUSES])

/**
 * The website's headers the visitor receives. Cookies, content and transfer codings (`fetch` has
 * already decoded the body) and connection headers are never passed on. Next keeps a header the
 * proxy or `next.config.ts` already set for the original path over the one sent here, so on Sim
 * Cloud the platform's `Content-Security-Policy` and frame options win over the website's.
 */
const PASSED_HEADERS = [
  'cache-control',
  'content-language',
  'content-security-policy',
  'content-type',
  'referrer-policy',
  'x-content-type-options',
  'x-frame-options',
  'x-robots-tag',
] as const

const SITE_ORIGIN = new URL(SIM_SITE_URL).origin

export type WebsitePageFailure =
  | 'invalid_origin'
  | 'too_long'
  | 'held'
  | 'unreachable'
  | 'timeout'
  | 'bad_status'
  | 'bad_redirect'
  | 'too_large'

type WebsitePageResult =
  | { ok: true; status: number; headers: Headers; body: Uint8Array<ArrayBuffer> | null }
  | { ok: false; reason: WebsitePageFailure }

let unavailable: { origin: string; until: number } | null = null

/**
 * A redirect target as the visitor should follow it. The website's own addresses (its private
 * origin, from a server-built absolute redirect, or the canonical `www.sim.ai`) become a path on
 * the host the visitor is on, so staging stays on staging; any other site is kept as written.
 * A path that starts with `//` is collapsed so it can never read as another host.
 */
function publicLocation(location: string, requested: URL): string | null {
  let target: URL
  try {
    target = new URL(location, requested)
  } catch {
    return null
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return null
  if (target.origin !== requested.origin && target.origin !== SITE_ORIGIN) return target.href
  return `/${target.pathname.replace(/^[/\\]+/, '')}${target.search}${target.hash}`
}

/**
 * Fetches the website's response for `pathname` and `search` (as the visitor sent them, already
 * percent-encoded) from its private origin. Setting them on a URL built from the configured origin
 * can never change the host the request goes to.
 */
export async function fetchWebsitePage(
  configuredOrigin: string,
  pathname: string,
  search: string,
  limits: WebsitePageFetchLimits = WEBSITE_PAGE_FETCH_LIMITS
): Promise<WebsitePageResult> {
  const origin = parseOrigin(configuredOrigin)
  if (!origin) return { ok: false, reason: 'invalid_origin' }
  if (pathname.length + search.length > MAX_TARGET_LENGTH) return { ok: false, reason: 'too_long' }
  if (unavailable?.origin === origin.origin && Date.now() < unavailable.until) {
    return { ok: false, reason: 'held' }
  }

  const target = new URL(origin)
  target.pathname = pathname
  target.search = search

  const signal = AbortSignal.timeout(limits.timeoutMs)
  let response: Response
  try {
    response = await fetch(target, {
      method: 'GET',
      redirect: 'manual',
      cache: 'no-store',
      signal,
    })
  } catch (error) {
    unavailable = { origin: origin.origin, until: Date.now() + UNAVAILABLE_HOLD_MS }
    return { ok: false, reason: isTimeout(error) ? 'timeout' : 'unreachable' }
  }
  unavailable = null

  const refuse = async (reason: WebsitePageFailure): Promise<WebsitePageResult> => {
    await response.body?.cancel().catch(() => {})
    return { ok: false, reason }
  }

  if (!PASSED_STATUSES.has(response.status)) return refuse('bad_status')

  const headers = new Headers()
  for (const name of PASSED_HEADERS) {
    const value = response.headers.get(name)
    if (value) headers.set(name, value)
  }

  if (REDIRECT_STATUSES.has(response.status)) {
    const location = publicLocation(response.headers.get('location') ?? '', target)
    if (!location) return refuse('bad_redirect')
    headers.set('location', location)
    await response.body?.cancel().catch(() => {})
    return { ok: true, status: response.status, headers, body: null }
  }

  let body: Buffer
  try {
    body = await readResponseToBufferWithLimit(response, {
      maxBytes: limits.maxBytes,
      label: 'Website page',
    })
  } catch (error) {
    if (isPayloadSizeLimitError(error)) return { ok: false, reason: 'too_large' }
    await response.body?.cancel().catch(() => {})
    return { ok: false, reason: isTimeout(error) || signal.aborted ? 'timeout' : 'unreachable' }
  }
  return { ok: true, status: response.status, headers, body: new Uint8Array(body) }
}
