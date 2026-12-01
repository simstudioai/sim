import { validateExternalUrl } from '@/lib/core/security/input-validation'
import {
  type SecureFetchRetryOptions,
  secureFetchWithRetry,
} from '@/lib/knowledge/documents/secure-fetch.server'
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
  let url = (typeof rawUrl === 'string' ? rawUrl : '').trim().replace(/\/+$/, '')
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
    baseUrl: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
    basePath: normalizePath(parsed.pathname).replace(/\/+$/, ''),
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
        (pattern.startsWith('/') ? pattern : `/${pattern}`).replace(/\/+$/, '')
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
 * Fetches a resource on the configured site, or `null` when it does not exist (404 or 410). A
 * redirect is refused before it is followed unless it stays on the site's host and, for a page,
 * within the configured scope (`allowsTarget`), so configured headers never reach another host
 * and a page never indexes content from outside the scope.
 */
export async function fetchSiteResource(
  url: string,
  site: WebsiteSite,
  headers: Record<string, string>,
  accept: string,
  maxBytes: number,
  retryOptions?: SecureFetchRetryOptions,
  allowsTarget?: (target: URL) => boolean
): Promise<{ body: Buffer; contentType: string } | null> {
  const deadline = AbortSignal.timeout(REQUEST_DEADLINE_MS)
  const response = await secureFetchWithRetry(
    url,
    {
      profile: 'configuredEndpoint',
      method: 'GET',
      signal: deadline,
      headers: { ...headers, Accept: accept, 'User-Agent': `${WEBSITE_CRAWLER_TOKEN}/1.0` },
      assertRedirectTarget: (target) => {
        const next = new URL(target)
        if (!onSiteHost(next, site)) throw new Error(`The site redirected ${url} off its host`)
        if (allowsTarget && !allowsTarget(next))
          throw new Error(`The site redirected ${url} outside the configured scope`)
      },
    },
    {
      timeout: ATTEMPT_TIMEOUT_MS,
      retryBudgetMs: REQUEST_DEADLINE_MS,
      ...retryOptions,
      signal: deadline,
      maxResponseBytes: maxBytes,
    }
  )
  if (response.status === 404 || response.status === 410) return null
  if (!response.ok) throw new Error(`The site returned status ${response.status} for ${url}`)
  return {
    body: Buffer.from(await response.arrayBuffer()),
    contentType: response.headers.get('content-type') ?? '',
  }
}
