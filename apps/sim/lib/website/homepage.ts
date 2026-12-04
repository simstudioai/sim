import { LRUCache } from 'lru-cache'
import {
  isPayloadSizeLimitError,
  readResponseToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'

/**
 * The public website (`simstudioai/site`) is a separately deployed static service. The platform
 * keeps `/`, and answers an anonymous visitor there with the website's homepage, fetched privately
 * from `LANDING_INTERNAL_ORIGIN` (or its Markdown copy, `/index.md`, for a client that asks for
 * Markdown). The fetch forwards nothing from the visitor's request and accepts only a small,
 * prompt, cookie-free document of the expected type, an HTML page also needing its own page policy
 * that keeps script execution tight: anything else is refused, and the caller serves its fallback.
 */

/** Bounds on the homepage fetch; the website's homepage is a few hundred kilobytes. */
export interface HomepageFetchLimits {
  /** Deadline for the whole exchange: connecting, the response headers and the body. */
  timeoutMs: number
  /** Largest body accepted. */
  maxBytes: number
}

const HOMEPAGE_FETCH_LIMITS: HomepageFetchLimits = {
  timeoutMs: 5_000,
  maxBytes: 2 * 1024 * 1024,
}

/** How long a fetched homepage is served before the next request refetches it. */
const HOMEPAGE_FRESH_MS = 60_000
/** How long a fetched homepage may still be served while the website keeps failing. */
const HOMEPAGE_STALE_LIMIT_MS = 60 * 60_000

type HomepageFetchFailure =
  | 'invalid_origin'
  | 'unreachable'
  | 'timeout'
  | 'redirect'
  | 'bad_status'
  | 'wrong_type'
  | 'sets_cookie'
  | 'no_policy'
  | 'multiple_policies'
  | 'unsafe_policy'
  | 'empty'
  | 'too_large'

/** The homepage as HTML, or as the Markdown copy the website publishes for agents. */
export type HomepageFormat = 'html' | 'markdown'

const FORMATS: Record<HomepageFormat, { path: string; mediaType: string }> = {
  html: { path: '/', mediaType: 'text/html' },
  markdown: { path: '/index.md', mediaType: 'text/markdown' },
}

interface WebsiteHomepage {
  body: string
  /** The website's page policy; Markdown is not rendered as a page and carries none. */
  contentSecurityPolicy: string | null
}

/**
 * Whether an `Accept` header names `text/markdown` with a nonzero quality (RFC 9110 §12.5.1),
 * in any position of a mixed list. `text/markdown;q=0` declines it.
 */
export function acceptsMarkdown(accept: string | null): boolean {
  if (!accept) return false
  return accept.split(',').some((range) => {
    const [mediaRange, ...params] = range.split(';').map((part) => part.trim().toLowerCase())
    if (mediaRange !== 'text/markdown') return false
    const quality = params.find((param) => param.startsWith('q='))
    if (!quality) return true
    const value = Number(quality.slice(2))
    return Number.isFinite(value) && value > 0
  })
}

type HomepageFetchResult =
  | ({ ok: true } & WebsiteHomepage)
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

/** Script sources that would let a bad website change widen script execution at the app root. */
const UNSAFE_SCRIPT_SOURCES = new Set(["'unsafe-inline'", "'unsafe-eval'", '*', 'data:', 'http:'])

/**
 * Whether a page policy restricts script to safe sources: `script-src`, or `default-src` when it is
 * absent, must exist and allow none of {@link UNSAFE_SCRIPT_SOURCES}.
 */
function isSafePolicy(policy: string): boolean {
  const directives = new Map<string, string[]>()
  for (const directive of policy.split(';')) {
    const [name, ...sources] = directive.trim().split(/\s+/)
    if (name && !directives.has(name.toLowerCase())) {
      directives.set(name.toLowerCase(), sources)
    }
  }
  const scriptSources = directives.get('script-src') ?? directives.get('default-src')
  if (!scriptSources) return false
  return !scriptSources.some((source) => UNSAFE_SCRIPT_SOURCES.has(source.toLowerCase()))
}

/**
 * Fetches the website's homepage from its private origin. The request is built here, not copied
 * from the visitor's: no cookie, authorization or forwarding header can reach the website, and no
 * upstream header but the page policy reaches the visitor.
 */
export async function fetchWebsiteHomepage(
  configuredOrigin: string,
  format: HomepageFormat = 'html',
  limits: HomepageFetchLimits = HOMEPAGE_FETCH_LIMITS
): Promise<HomepageFetchResult> {
  const { path, mediaType: expectedType } = FORMATS[format]
  const origin = parseOrigin(configuredOrigin)
  if (!origin) return { ok: false, reason: 'invalid_origin' }

  const signal = AbortSignal.timeout(limits.timeoutMs)
  let response: Response
  try {
    response = await fetch(new URL(path, origin), {
      method: 'GET',
      redirect: 'manual',
      cache: 'no-store',
      headers: { Accept: expectedType },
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
  if (mediaType !== expectedType) return refuse('wrong_type')
  if (response.headers.has('set-cookie')) return refuse('sets_cookie')

  let contentSecurityPolicy: string | null = null
  if (format === 'html') {
    /**
     * The website owns its page policy, so it is carried over rather than copied here, where it
     * would drift. Headers joins repeated fields with a comma, which a single policy never contains.
     */
    contentSecurityPolicy = response.headers.get('content-security-policy')
    if (!contentSecurityPolicy) return refuse('no_policy')
    if (contentSecurityPolicy.includes(',')) return refuse('multiple_policies')
    if (!isSafePolicy(contentSecurityPolicy)) return refuse('unsafe_policy')
  }

  let body: Buffer
  try {
    body = await readResponseToBufferWithLimit(response, {
      maxBytes: limits.maxBytes,
      label: 'Website homepage',
    })
  } catch (error) {
    if (isPayloadSizeLimitError(error)) return { ok: false, reason: 'too_large' }
    await response.body?.cancel().catch(() => {})
    // The request's deadline also aborts its body stream, so a stalled body ends here.
    return { ok: false, reason: isTimeout(error) || signal.aborted ? 'timeout' : 'unreachable' }
  }
  if (body.byteLength === 0) return { ok: false, reason: 'empty' }

  return { ok: true, body: body.toString('utf8'), contentSecurityPolicy }
}

class HomepageFetchError extends Error {
  constructor(readonly reason: HomepageFetchFailure) {
    super(`Website homepage refused: ${reason}`)
  }
}

interface CachedHomepage extends WebsiteHomepage {
  fetchedAt: number
}

/**
 * The last good homepage, one entry per format of the one configured origin. Concurrent misses
 * share one fetch, and a failed refresh keeps serving the previous copy. Safe to share across
 * visitors because the request carries nothing from any of them. Freshness reads wall time on
 * every check, so the window is testable.
 */
const homepageCache = new LRUCache<
  string,
  CachedHomepage,
  { origin: string; format: HomepageFormat }
>({
  max: 2,
  ttl: HOMEPAGE_FRESH_MS,
  perf: { now: () => Date.now() },
  ttlResolution: 0,
  allowStaleOnFetchRejection: true,
  noDeleteOnFetchRejection: true,
  fetchMethod: async (_key, _stale, { context }) => {
    const result = await fetchWebsiteHomepage(context.origin, context.format)
    if (!result.ok) throw new HomepageFetchError(result.reason)
    return {
      body: result.body,
      contentSecurityPolicy: result.contentSecurityPolicy,
      fetchedAt: Date.now(),
    }
  },
})

type HomepageResult =
  | ({ ok: true; stale: boolean } & WebsiteHomepage)
  | { ok: false; reason: HomepageFetchFailure | 'stale_expired' }

/**
 * The website's homepage for `/` in the requested format: fresh for a minute, then refetched by
 * the next request; while the website keeps failing, the last good copy is served for up to an
 * hour. Not tied to any visitor's request signal, since one fetch serves every waiting visitor.
 */
export async function getWebsiteHomepage(
  origin: string,
  format: HomepageFormat
): Promise<HomepageResult> {
  let cached: CachedHomepage | undefined
  try {
    cached = await homepageCache.fetch(`${format} ${origin}`, { context: { origin, format } })
  } catch (error) {
    return { ok: false, reason: error instanceof HomepageFetchError ? error.reason : 'unreachable' }
  }
  if (!cached) return { ok: false, reason: 'unreachable' }
  const age = Date.now() - cached.fetchedAt
  if (age > HOMEPAGE_STALE_LIMIT_MS) return { ok: false, reason: 'stale_expired' }
  return {
    ok: true,
    stale: age > HOMEPAGE_FRESH_MS,
    body: cached.body,
    contentSecurityPolicy: cached.contentSecurityPolicy,
  }
}
