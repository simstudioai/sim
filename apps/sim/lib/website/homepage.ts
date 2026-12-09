import { promisify } from 'node:util'
import { brotliCompress, gzip, constants as zlibConstants } from 'node:zlib'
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
/**
 * How long a failed fetch answers for itself while there is no copy to serve, so a website that is
 * down does not hold each visitor for the full timeout before the fallback page.
 */
const HOMEPAGE_FAILURE_HOLD_MS = 10_000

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

/** A content coding the homepage is also kept in, compressed once per fetched copy. */
export type ContentCoding = 'br' | 'gzip'

/** Preferred first when a client accepts several codings equally. */
const CONTENT_CODINGS: readonly ContentCoding[] = ['br', 'gzip']

interface WebsiteHomepage {
  body: string
  /** The website's page policy; Markdown is not rendered as a page and carries none. */
  contentSecurityPolicy: string | null
  /** The website's indexing directives (`X-Robots-Tag`), when known, or `noindex` when it asked for one. */
  robotsTag: string | null
}

/** Indexing directives that may be passed on as written. */
const ROBOTS_DIRECTIVES = new Set([
  'all',
  'index',
  'follow',
  'noindex',
  'nofollow',
  'none',
  'noarchive',
  'nosnippet',
  'noimageindex',
  'notranslate',
])
const ROBOTS_LIMIT_DIRECTIVE = /^max-(?:snippet|image-preview|video-preview):[a-z0-9-]+$/

/**
 * A `noindex` or `none`, alone or scoped to one crawler (`googlebot: noindex`); the value of a
 * `max-*:` limit (`max-image-preview:none`) is not one.
 */
const NOINDEX_DIRECTIVE = /^(?:(?!max-)[\w-]+:\s*)?(?:noindex|none)$/

/**
 * The website's `X-Robots-Tag` when every directive in it is a known one, so its indexing choice
 * (e.g. `noindex` on a non-indexable build) holds at `/` too without passing anything else on.
 * A header with an unknown directive is not passed on, but a `noindex` in it still is, as a plain
 * `noindex`: `/` can only end up stricter than the website asked, never more indexable.
 */
function readRobotsTag(value: string | null): string | null {
  if (!value) return null
  const directives = value.split(',').map((directive) => directive.trim().toLowerCase())
  const known = directives.every(
    (directive) => ROBOTS_DIRECTIVES.has(directive) || ROBOTS_LIMIT_DIRECTIVE.test(directive)
  )
  if (known) return directives.join(', ')
  return directives.some((directive) => NOINDEX_DIRECTIVE.test(directive)) ? 'noindex' : null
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

/**
 * The content coding to send a client, from its `Accept-Encoding` (RFC 9110 §12.5.3): the
 * acceptable coding it weights highest, `br` on a tie, or `null` for the uncompressed body when it
 * accepts neither (`q=0`, or `*;q=0` with neither named) or weights `identity` higher. A tie with
 * `identity` sends the compressed body.
 */
export function negotiateContentCoding(acceptEncoding: string | null): ContentCoding | null {
  if (!acceptEncoding) return null
  const weights = new Map<string, number>()
  for (const entry of acceptEncoding.split(',')) {
    const [name, ...params] = entry.split(';').map((part) => part.trim().toLowerCase())
    const coding = name === 'x-gzip' ? 'gzip' : name
    if (!coding || weights.has(coding)) continue
    const quality = params.find((param) => param.startsWith('q='))
    const weight = quality === undefined ? 1 : Number(quality.slice(2))
    weights.set(coding, Number.isFinite(weight) ? weight : 0)
  }
  let chosen: ContentCoding | null = null
  let chosenWeight = 0
  for (const coding of CONTENT_CODINGS) {
    const weight = weights.get(coding) ?? weights.get('*') ?? 0
    if (weight > chosenWeight) {
      chosen = coding
      chosenWeight = weight
    }
  }
  return chosenWeight >= (weights.get('identity') ?? 0) ? chosen : null
}

const gzipAsync = promisify(gzip)
const brotliAsync = promisify(brotliCompress)

/**
 * Compresses a fetched copy once, off the event loop, so serving it costs no compression. Brotli
 * quality 9 is within about 2% of its maximum on the homepage at a small fraction of the time.
 */
async function encodeBody(text: string): Promise<Record<ContentCoding, Uint8Array<ArrayBuffer>>> {
  const body = Buffer.from(text, 'utf8')
  const [br, gzipped] = await Promise.all([
    brotliAsync(body, {
      params: {
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
        [zlibConstants.BROTLI_PARAM_QUALITY]: 9,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: body.byteLength,
      },
    }),
    gzipAsync(body),
  ])
  return { br: new Uint8Array(br), gzip: new Uint8Array(gzipped) }
}

type HomepageFetchResult =
  | ({ ok: true } & WebsiteHomepage)
  | { ok: false; reason: HomepageFetchFailure }

/**
 * Parses the configured origin. Only a bare `http(s)://host[:port]` is accepted, so the request
 * can never carry credentials, a path or a query from configuration.
 */
export function parseOrigin(configured: string): URL | null {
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

/** Whether a fetch failed on its deadline (`AbortSignal.timeout`) rather than on the network. */
export function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

/** Keyword sources that would let a bad website change widen script execution at the app root. */
const UNSAFE_SCRIPT_KEYWORDS = new Set(["'unsafe-inline'", "'unsafe-eval'"])
/** A bare scheme source (`https:`, `data:`, `blob:`), which allows any script from that scheme. */
const SCHEME_SOURCE = /^[a-z][a-z0-9+.-]*:$/

function isSafeScriptSource(source: string): boolean {
  const value = source.toLowerCase()
  if (UNSAFE_SCRIPT_KEYWORDS.has(value)) return false
  if (SCHEME_SOURCE.test(value)) return false
  /** `*` alone, or a wildcard host such as `https://*.example.com`, is open-ended. */
  if (!value.startsWith("'") && value.includes('*')) return false
  return true
}

/** Script directives that override `script-src` for elements and attributes when present. */
const ELEMENT_SCRIPT_DIRECTIVES = ['script-src-elem', 'script-src-attr'] as const

/** Who may frame the page, if the policy says: it overrides the route's `X-Frame-Options: DENY`. */
const SAFE_FRAME_ANCESTORS = new Set(["'none'", "'self'"])

/**
 * Whether a page policy restricts script to safe sources: `script-src`, or `default-src` when it
 * is absent, must exist, and it and every `script-src-elem` / `script-src-attr` present may name
 * no unsafe keyword, bare scheme or wildcard host. A `frame-ancestors` it names may allow only
 * this origin, or none.
 */
function isSafePolicy(policy: string): boolean {
  const directives = new Map<string, string[]>()
  for (const directive of policy.split(';')) {
    const [name, ...sources] = directive.trim().split(/\s+/)
    if (name && !directives.has(name.toLowerCase())) {
      directives.set(name.toLowerCase(), sources)
    }
  }
  const frameAncestors = directives.get('frame-ancestors')
  if (frameAncestors?.some((source) => !SAFE_FRAME_ANCESTORS.has(source.toLowerCase()))) {
    return false
  }
  const scriptSources = directives.get('script-src') ?? directives.get('default-src')
  if (!scriptSources) return false
  return [
    ...scriptSources,
    ...ELEMENT_SCRIPT_DIRECTIVES.flatMap((name) => directives.get(name) ?? []),
  ].every(isSafeScriptSource)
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

  return {
    ok: true,
    body: body.toString('utf8'),
    contentSecurityPolicy,
    robotsTag: readRobotsTag(response.headers.get('x-robots-tag')),
  }
}

class HomepageFetchError extends Error {
  constructor(readonly reason: HomepageFetchFailure) {
    super(`Website homepage refused: ${reason}`)
  }
}

/** A fetched copy, with its body in each content coding; a visitor's `Accept-Encoding` picks one. */
interface EncodedHomepage extends WebsiteHomepage {
  encodedBodies: Record<ContentCoding, Uint8Array<ArrayBuffer>>
}

interface CachedHomepage extends EncodedHomepage {
  fetchedAt: number
}

/** Why and when the last refresh of each cached format failed, until one succeeds. */
const lastRefreshFailure = new LRUCache<string, { reason: HomepageFetchFailure; at: number }>({
  max: 2,
})

/**
 * The last good homepage, one entry per format of the one configured origin. Concurrent misses
 * share one fetch. Once a copy is a minute old it is still served at once while one background
 * refresh runs, so a slow or failing website never delays a visitor who has a copy to get, and a
 * failed refresh keeps the previous copy. Safe to share across visitors because the request
 * carries nothing from any of them. Freshness reads wall time on every check, so the window is
 * testable.
 */
interface HomepageCacheContext {
  origin: string
  format: HomepageFormat
}

const homepageCache = new LRUCache<string, CachedHomepage, HomepageCacheContext>({
  max: 2,
  ttl: HOMEPAGE_FRESH_MS,
  perf: { now: () => Date.now() },
  ttlResolution: 0,
  allowStale: true,
  allowStaleOnFetchRejection: true,
  noDeleteOnFetchRejection: true,
  fetchMethod: async (key, _stale, { context }) => {
    const result = await fetchWebsiteHomepage(context.origin, context.format)
    if (!result.ok) {
      lastRefreshFailure.set(key, { reason: result.reason, at: Date.now() })
      throw new HomepageFetchError(result.reason)
    }
    lastRefreshFailure.delete(key)
    return {
      body: result.body,
      encodedBodies: await encodeBody(result.body),
      contentSecurityPolicy: result.contentSecurityPolicy,
      robotsTag: result.robotsTag,
      fetchedAt: Date.now(),
    }
  },
})

type HomepageResult =
  | ({ ok: true; refreshFailure?: HomepageFetchFailure } & EncodedHomepage)
  | { ok: false; reason: HomepageFetchFailure | 'stale_expired' }

function failureReason(error: unknown): HomepageFetchFailure {
  return error instanceof HomepageFetchError ? error.reason : 'unreachable'
}

/**
 * The website's homepage for `/` in the requested format: fresh for a minute, then served while
 * the next refresh runs in the background. While the website keeps failing, the last good copy is
 * served for up to an hour (with the failed refresh's reason); past that, the visitor waits for a
 * refresh. With no copy to serve, a failure from the last ten seconds is the answer without
 * another fetch. Not tied to any visitor's request signal, since one fetch serves every waiting
 * visitor.
 */
export async function getWebsiteHomepage(
  origin: string,
  format: HomepageFormat
): Promise<HomepageResult> {
  const key = `${format} ${origin}`
  const failure = lastRefreshFailure.get(key)
  const copy = homepageCache.peek(key, { allowStale: true })
  const usable = copy !== undefined && Date.now() - copy.fetchedAt <= HOMEPAGE_STALE_LIMIT_MS
  if (!usable && failure && Date.now() - failure.at < HOMEPAGE_FAILURE_HOLD_MS) {
    return { ok: false, reason: failure.reason }
  }
  const context: HomepageCacheContext = { origin, format }
  const status: LRUCache.Status<string, CachedHomepage, HomepageCacheContext> = {}
  let cached: CachedHomepage | undefined
  try {
    cached = await homepageCache.fetch(key, { context, status })
    if (cached && Date.now() - cached.fetchedAt > HOMEPAGE_STALE_LIMIT_MS) {
      cached = await homepageCache.fetch(key, { context, status, allowStale: false })
    }
  } catch (error) {
    return { ok: false, reason: failureReason(error) }
  }
  if (!cached) return { ok: false, reason: failureReason(status.fetchError) }
  if (Date.now() - cached.fetchedAt > HOMEPAGE_STALE_LIMIT_MS) {
    return { ok: false, reason: lastRefreshFailure.get(key)?.reason ?? 'stale_expired' }
  }
  const refreshFailure = lastRefreshFailure.get(key)?.reason
  return {
    ok: true,
    ...(refreshFailure ? { refreshFailure } : {}),
    body: cached.body,
    encodedBodies: cached.encodedBodies,
    contentSecurityPolicy: cached.contentSecurityPolicy,
    robotsTag: cached.robotsTag,
  }
}
