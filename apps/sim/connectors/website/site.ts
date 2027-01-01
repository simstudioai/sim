import { interruptibleSleep } from '@sim/utils/helpers'
import { stripTrailingSlashes } from '@sim/utils/string'
import type { EgressProfile } from '@/lib/core/security/egress/profiles'
import type { HttpRedirectPolicy } from '@/lib/core/security/http-redirect-policy'
import { validateExternalUrl } from '@/lib/core/security/input-validation'
import type { SecureFetchResponse } from '@/lib/core/security/input-validation.server'
import {
  type SecureFetchRetryOptions,
  secureFetchWithRetry,
} from '@/lib/knowledge/documents/secure-fetch.server'
import { retryWithExponentialBackoff } from '@/lib/knowledge/documents/utils'
import { matchWildcard, normalizePath, WEBSITE_CRAWLER_TOKEN } from '@/connectors/website/robots'

/** The configured site: its origin, the path pages must sit under, and the host it may reach. */
export interface WebsiteSite {
  origin: string
  /** `https:` or `http:`; an HTTPS site never sends its headers over plain HTTP. */
  protocol: string
  /** The explicit port, `''` for the scheme's default; requests never move to another port. */
  port: string
  /** Configured URL without a trailing slash, e.g. `https://example.com/help`. */
  baseUrl: string
  /** Path pages must sit under, without a trailing slash; `''` at the host root. */
  basePath: string
  /** Hostname without a leading `www.`; the apex and `www` host count as one site. */
  hostKey: string
}

/**
 * Normalizes the configured URL and runs the structural SSRF check. Every request still goes
 * through {@link secureFetchWithRetry}, which resolves DNS, re-checks the resolved address and pins
 * the connection to it.
 */
export function resolveSite(rawUrl: unknown): WebsiteSite {
  let url = stripTrailingSlashes((typeof rawUrl === 'string' ? rawUrl : '').trim())
  if (!url) throw new Error('Website URL is required')
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(url) && !/^https?:\/\//i.test(url))
    throw new Error('Website URL must use http or https')
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`
  const validation = validateExternalUrl(url, 'siteUrl', 'configuredEndpoint')
  if (!validation.isValid) throw new Error(validation.error || 'Invalid website URL')
  const parsed = new URL(url)
  if (parsed.username || parsed.password)
    throw new Error('Website URL must not contain credentials')
  return {
    origin: parsed.origin,
    protocol: parsed.protocol,
    port: parsed.port,
    baseUrl: `${parsed.origin}${stripTrailingSlashes(parsed.pathname)}`,
    basePath: stripTrailingSlashes(normalizePath(parsed.pathname)),
    hostKey: parsed.hostname.replace(/^www\./, '').toLowerCase(),
  }
}

/**
 * Whether a URL is on the configured site: its host and port over its scheme, or the same host
 * upgraded from HTTP on the default port to HTTPS on the default port.
 */
function onSiteHost(url: URL, site: WebsiteSite): boolean {
  const sameService = url.protocol === site.protocol && url.port === site.port
  const upgraded = site.protocol === 'http:' && !site.port && url.protocol === 'https:' && !url.port
  return (
    (sameService || upgraded) &&
    !url.username &&
    !url.password &&
    url.hostname.replace(/^www\./, '').toLowerCase() === site.hostKey
  )
}

/** `location`, resolved against `base`, when it is an http(s) URL on the configured site's host. */
export function siteUrl(location: string, base: string, site: WebsiteSite): URL | null {
  try {
    const url = new URL(location, base)
    return onSiteHost(url, site) ? url : null
  } catch {
    return null
  }
}

/** Whether `path` is `prefix` itself or sits beneath it; `/guides` never captures `/guides-old`. */
export function isUnderPath(path: string, prefix: string): boolean {
  return !prefix || path === prefix || path.startsWith(`${prefix}/`)
}

/**
 * Comma-separated path patterns as matchers. A pattern matches the path it names and everything
 * beneath it; `*` matches any run of characters, including `/`.
 */
export function pathPatterns(value: unknown): ((path: string) => boolean)[] {
  if (typeof value !== 'string') return []
  return value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((pattern) => {
      const prefix = normalizePath(
        stripTrailingSlashes(pattern.startsWith('/') ? pattern : `/${pattern}`)
      )
      if (!prefix.includes('*')) return (path: string) => isUnderPath(path, prefix)
      return (path: string) =>
        matchWildcard(prefix, path, true) !== -1 || matchWildcard(`${prefix}/`, path, false) !== -1
    })
}

/** Header names a configured credential may never set: they belong to the connection or a person. */
const RESERVED_HEADERS = new Set([
  'connection',
  'content-length',
  'cookie',
  'host',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
])

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
/** Visible ASCII and spaces; anything else could smuggle a second header or a request line. */
const HEADER_VALUE = /^[\x20-\x7e]*$/

/**
 * The request header a configured credential names, as one `Name: value` line; an empty
 * credential names none. Throws on a malformed or reserved header, or on more than one line.
 */
export function parseRequestHeader(credential: string): Record<string, string> {
  const line = credential.trim()
  if (!line) return {}
  const separator = line.indexOf(':')
  const name = separator > 0 ? line.slice(0, separator).trim() : ''
  const value = separator > 0 ? line.slice(separator + 1).trim() : ''
  if (!HEADER_NAME.test(name) || !value || !HEADER_VALUE.test(value))
    throw new Error('The request header must be one "Name: value" line')
  const key = name.toLowerCase()
  if (RESERVED_HEADERS.has(key) || key.startsWith('proxy-') || key.startsWith('sec-'))
    throw new Error(`The ${name} header cannot be configured`)
  return { [key]: value }
}

/** Per-attempt and whole-request deadlines, so a stalled host cannot hold a sync. */
const ATTEMPT_TIMEOUT_MS = 30_000
const REQUEST_DEADLINE_MS = 120_000

/**
 * robots.txt bytes parsed, the 500 KiB minimum RFC 9309 sets; a longer file is read only that far
 * rather than failing the sync.
 */
const ROBOTS_PARSE_BYTES = 500 * 1024

/** The pace robots.txt's Crawl-delay asks a sync's requests to keep. */
export interface SitePace {
  delayMs: number
  /** Holds a request, or a redirect hop, until its turn. */
  wait: (signal?: AbortSignal) => Promise<void>
}

/**
 * Spaces requests at least `delayMs` apart, one turn at a time in the order they ask, however
 * many run at once: the Crawl-delay a site requests, applied to every request of the sync and to
 * every redirect hop, which waits its turn like any other request.
 */
export function sitePace(delayMs: number): SitePace {
  let lastAt = Number.NEGATIVE_INFINITY
  let turns: Promise<void> = Promise.resolve()
  return {
    delayMs,
    wait: (signal) => {
      const turn = turns.then(async () => {
        signal?.throwIfAborted()
        const wait = lastAt + delayMs - Date.now()
        if (wait > 0) await interruptibleSleep(wait, signal)
        signal?.throwIfAborted()
        lastAt = Date.now()
      })
      turns = turn.catch(() => {})
      return turn
    },
  }
}

interface SiteRequest {
  url: string
  headers: Record<string, string>
  accept: string
  retryOptions?: SecureFetchRetryOptions
  /** Paces the request and each redirect hop; a retry waits at least the delay. */
  pace?: SitePace
  /**
   * The egress the request may reach: the configured site's own by default, `contentFetch` for a
   * host the site only pointed to, which never reaches a private network or loopback.
   */
  profile?: Extract<EgressProfile, 'configuredEndpoint' | 'contentFetch'>
}

/** A redirect the request may not follow: off the site's host, or out of the configured scope. */
export class RedirectOutOfScopeError extends Error {
  constructor(
    from: string,
    readonly target: URL,
    where: 'off its host' | 'outside the configured scope'
  ) {
    super(`The site redirected ${from} ${where}`)
  }
}

/**
 * Redirects confined to the site keep the configured header: `www` and apex, or an HTTP-to-HTTPS
 * upgrade, count as one host, and a gateway in front of it needs the header on whichever of them
 * it redirects to.
 */
const SAME_SITE_REDIRECTS: HttpRedirectPolicy = {
  mode: 'standard',
  sendCredentialsOnCrossOriginRedirect: true,
}

/**
 * One GET on behalf of the site. `retryOptions.signal`, when given, bounds it alongside the
 * request's own deadline. The crawler's User-Agent and Accept survive every redirect hop; what
 * happens to the configured header is the redirect policy's call.
 */
async function siteGet(
  { url, headers, accept, retryOptions, pace, profile = 'configuredEndpoint' }: SiteRequest,
  maxBytes: number,
  redirect: { policy: HttpRedirectPolicy; assertTarget?: (target: URL) => void }
): Promise<SecureFetchResponse> {
  await pace?.wait(retryOptions?.signal)
  const signals = [AbortSignal.timeout(REQUEST_DEADLINE_MS)]
  if (retryOptions?.signal) signals.push(retryOptions.signal)
  const deadline = AbortSignal.any(signals)
  const fetchOptions = {
    profile,
    method: 'GET',
    signal: deadline,
    headers: { ...headers, Accept: accept, 'User-Agent': `${WEBSITE_CRAWLER_TOKEN}/1.0` },
    redirectPolicy: redirect.policy,
    assertRedirectTarget: (target: string) => redirect.assertTarget?.(new URL(target)),
    ...(pace ? { beforeRedirect: () => pace.wait(deadline) } : {}),
  }
  const { timeout = ATTEMPT_TIMEOUT_MS, ...backoff } = {
    retryBudgetMs: REQUEST_DEADLINE_MS,
    ...retryOptions,
    signal: deadline,
  }
  if (!pace?.delayMs)
    return secureFetchWithRetry(url, fetchOptions, {
      ...backoff,
      timeout,
      maxResponseBytes: maxBytes,
    })
  // A retry waits its turn among every request of the sync, after a backoff of at least the delay.
  let attempts = 0
  return retryWithExponentialBackoff(
    async () => {
      if (attempts++ > 0) await pace.wait(deadline)
      return secureFetchWithRetry(url, fetchOptions, {
        timeout,
        maxResponseBytes: maxBytes,
        readAheadBytes: backoff.readAheadBytes,
        maxRetries: 0,
        signal: deadline,
      })
    },
    { ...backoff, initialDelayMs: Math.max(backoff.initialDelayMs ?? 1000, pace.delayMs) }
  )
}

/**
 * Fetches a resource on the configured site, or `null` when it does not exist (404 or 410). A
 * redirect is refused with {@link RedirectOutOfScopeError} before it is followed unless it stays on
 * the site's host and, for a page, within the configured scope (`allowsTarget`), so a page never
 * indexes content from outside the scope. The configured header follows the allowed hops
 * ({@link SAME_SITE_REDIRECTS}).
 */
export async function fetchSiteResource(
  request: SiteRequest & { site: WebsiteSite },
  maxBytes: number,
  allowsTarget?: (target: URL) => boolean
): Promise<{ body: Buffer; headers: SecureFetchResponse['headers'] } | null> {
  const response = await siteGet(request, maxBytes, {
    policy: SAME_SITE_REDIRECTS,
    assertTarget: (target) => {
      if (!onSiteHost(target, request.site))
        throw new RedirectOutOfScopeError(request.url, target, 'off its host')
      if (allowsTarget && !allowsTarget(target))
        throw new RedirectOutOfScopeError(request.url, target, 'outside the configured scope')
    },
  })
  if (response.status === 404 || response.status === 410) return null
  if (!response.ok)
    throw new Error(`The site returned status ${response.status} for ${request.url}`)
  return {
    body: Buffer.from(await response.arrayBuffer()),
    headers: response.headers,
  }
}

/**
 * The text of at most `maxBytes` of a body, cancelling the rest of the transfer as soon as the
 * limit is read. A body that reaches the limit loses its unterminated last line, which read whole
 * could mean something else.
 */
async function readTextPrefix(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number
): Promise<string> {
  if (!body) return ''
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (length < maxBytes) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      length += value.byteLength
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  const text = Buffer.concat(chunks).subarray(0, maxBytes).toString('utf8')
  // A body that filled the limit may continue past it.
  if (length < maxBytes) return text
  return text.slice(0, Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1)
}

/**
 * The site's robots.txt as text, or `null` when it is unavailable, per RFC 9309: any 4xx but 429
 * means there are no rules. Redirects are followed to any host, still through the SSRF guard;
 * the file is only read, and the pages it governs stay on the site. Hops within the site keep the
 * configured header, as pages and sitemaps do; from the first hop off the site the request starts
 * over without it, so it never reaches a host the site did not name, and as a content fetch, so a
 * site cannot point it into a private network the configured site may reach. A file over
 * {@link ROBOTS_PARSE_BYTES} is parsed up to that point.
 */
export async function fetchRobotsText({
  site,
  headers,
  retryOptions,
}: {
  site: WebsiteSite
  headers: Record<string, string>
  retryOptions?: SecureFetchRetryOptions
}): Promise<string | null> {
  const get = (url: string, requestHeaders: Record<string, string>, onSite: boolean) =>
    siteGet(
      {
        url,
        headers: requestHeaders,
        accept: 'text/plain',
        retryOptions: { ...retryOptions, readAheadBytes: ROBOTS_PARSE_BYTES },
        profile: onSite ? 'configuredEndpoint' : 'contentFetch',
      },
      // Uncapped in transport, which would fail the fetch: the read stops at ROBOTS_PARSE_BYTES.
      Number.MAX_SAFE_INTEGER,
      {
        policy: SAME_SITE_REDIRECTS,
        assertTarget: (target) => {
          if (onSite && !onSiteHost(target, site))
            throw new RedirectOutOfScopeError(url, target, 'off its host')
        },
      }
    )
  let response: SecureFetchResponse
  try {
    response = await get(`${site.origin}/robots.txt`, headers, true)
  } catch (error) {
    if (!(error instanceof RedirectOutOfScopeError)) throw error
    response = await get(error.target.toString(), {}, false)
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    if (response.status >= 400 && response.status < 500 && response.status !== 429) return null
    throw new Error(`The site returned status ${response.status} for its robots.txt`)
  }
  return readTextPrefix(response.body, ROBOTS_PARSE_BYTES)
}
