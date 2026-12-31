import { gunzipSync } from 'node:zlib'
import { stripTrailingSlashes } from '@sim/utils/string'
import { Parser } from 'htmlparser2'
import type { SecureFetchRetryOptions } from '@/lib/knowledge/documents/secure-fetch.server'
import { normalizePath, type RobotsPolicy } from '@/connectors/website/robots'
import {
  fetchSiteResource,
  isUnderPath,
  type SitePace,
  siteUrl,
  type WebsiteSite,
} from '@/connectors/website/site'

/** Bytes read from one sitemap, compressed or not. */
const SITEMAP_MAX_BYTES = 5 * 1024 * 1024
/** Decompressed ceiling of a gzipped sitemap. */
const SITEMAP_MAX_DECOMPRESSED_BYTES = 50 * 1024 * 1024

/**
 * Sitemap documents read in one discovery, bounding a hostile or huge sitemap index. Children an
 * index lists past it are skipped and the listing reported as truncated.
 */
const MAX_SITEMAP_DOCUMENTS = 20

/**
 * Entries read from one sitemap document, the sitemaps.org limit. A document listing more is read
 * only that far, and the listing reported as truncated, so its size bounds work and memory
 * however small its entries are.
 */
const MAX_SITEMAP_ENTRIES = 50_000

/**
 * Pages accumulated across every sitemap read. Reaching it truncates the listing, which the
 * caller must report so deletion reconciliation never treats unlisted pages as removed.
 */
const MAX_SITEMAP_PAGES = 50_000

/** Characters handed to the XML parser at a time, so a read that has what it needs stops early. */
const PARSE_CHUNK_CHARS = 64 * 1024

/** Paths that are files rather than pages; only HTML pages are indexed from a sitemap. */
const NON_PAGE_PATH =
  /\.(xml|gz|json|ya?ml|txt|csv|png|jpe?g|gif|svg|webp|ico|pdf|docx?|xlsx?|pptx?|zip|css|js|mp4|mp3)$/i

/** A page a sitemap lists, by the URL its document is identified by. */
export interface WebsitePage {
  /** Canonical page URL without its fragment; the document's external ID and source URL. */
  url: string
  path: string
  /** The sitemap's `<lastmod>`, as an ISO timestamp, when it gives a valid one. */
  lastModified?: string
}

/** The pages one discovery found, and why they may not be all the site has. */
export interface WebsiteDiscovery {
  pages: WebsitePage[]
  /** The site offered more than one discovery reads (pages, sitemap entries or documents). */
  truncated: boolean
  /** A source the site points to could not be read, so pages it lists may be missing. */
  incomplete: boolean
}

interface SitemapDiscoveryOptions {
  /** A sitemap on the site's host to read instead of the discovered ones. */
  configuredSitemap?: string
  /** Pages to discover before stopping. */
  limit?: number
  /** Retry policy for every sitemap request; its `signal` bounds the whole discovery. */
  retryOptions?: SecureFetchRetryOptions
  /** The pace the site's Crawl-delay asks sitemap requests to keep. */
  pace?: SitePace
}

/** No sitemap could be read because each one is missing or not a sitemap, rather than failing. */
export class SitemapUnavailableError extends Error {}

/** What a page must satisfy to be synced: the site, its robots.txt, and the configured paths. */
export interface WebsiteScope {
  site: WebsiteSite
  robots: RobotsPolicy
  include: ((path: string) => boolean)[]
  exclude: ((path: string) => boolean)[]
}

interface SitemapEntry {
  kind: 'url' | 'sitemap'
  loc: string
  lastmod?: string
}

/** An element's name without its namespace prefix, e.g. `sm:loc` → `loc`. */
const localName = (name: string) => name.slice(name.indexOf(':') + 1).toLowerCase()

/** A W3C datetime as sitemaps write `<lastmod>`: a date, optionally with a time and zone. */
const W3C_DATETIME =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/

/** A `<lastmod>` as an ISO timestamp, when it is a valid W3C datetime naming a real date. */
function lastModified(value: string | undefined): string | undefined {
  if (!value || !W3C_DATETIME.test(value)) return undefined
  // `Date` rolls 2026-02-30 over to March; a calendar date that does not round-trip is invalid.
  const day = new Date(`${value.slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value.slice(0, 10))
    return undefined
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString()
}

/**
 * Reads the entries of a sitemap or sitemap index in one linear pass with a streaming XML parser,
 * so CDATA, entities and namespace prefixes are handled and a malformed document cannot cost more
 * than its length. Only an entry's own `<loc>` and `<lastmod>` count, never those of extensions
 * nested inside it such as `<image:loc>`. Each entry goes to `visit` as it is read, and reading
 * stops early (`stopped`) when `visit` returns false or the document lists more entries than
 * {@link MAX_SITEMAP_ENTRIES}. `invalid` when the document is not a complete sitemap: an HTML page,
 * another document, or one cut off or left unbalanced; entries it gave before that still count.
 */
function readSitemapEntries(
  xml: string,
  visit: (entry: SitemapEntry) => boolean
): 'complete' | 'stopped' | 'invalid' {
  let root: string | undefined
  let depth = 0
  let closed = false
  let implied = false
  let stopped = false
  let count = 0
  let entry: { value: SitemapEntry; depth: number } | undefined
  let field: { name: 'loc' | 'lastmod'; depth: number } | undefined
  let text = ''
  const isSitemap = () => root === 'urlset' || root === 'sitemapindex'
  const parser = new Parser(
    {
      onopentag(name) {
        const element = localName(name)
        depth++
        if (depth === 1) root = element
        if (depth === 2 && isSitemap() && (element === 'url' || element === 'sitemap'))
          entry = { value: { kind: element, loc: '' }, depth }
        else if (
          entry &&
          depth === entry.depth + 1 &&
          (element === 'loc' || element === 'lastmod')
        ) {
          field = { name: element, depth }
          text = ''
        }
      },
      ontext(data) {
        if (field) text += data
      },
      onclosetag(_name, isImplied) {
        // The parser closes what a cut-off or unbalanced document left open; that is not a sitemap.
        implied ||= isImplied
        if (field && depth === field.depth) {
          if (entry) entry.value[field.name] = text.trim()
          field = undefined
        } else if (entry && depth === entry.depth) {
          if (entry.value.loc && !stopped)
            stopped = ++count > MAX_SITEMAP_ENTRIES || !visit(entry.value)
          entry = undefined
        }
        depth--
        if (depth === 0) closed = true
      },
    },
    { xmlMode: true, decodeEntities: true, recognizeCDATA: true }
  )
  for (let offset = 0; offset < xml.length && !stopped; offset += PARSE_CHUNK_CHARS)
    parser.write(xml.slice(offset, offset + PARSE_CHUNK_CHARS))
  if (stopped) return 'stopped'
  parser.end()
  return closed && !implied && isSitemap() ? 'complete' : 'invalid'
}

/** Query parameters that only attribute a visit, so they never make a page a different page. */
const TRACKING_PARAM = /^(utm_\w+|gclid|fbclid|msclkid)$/i

/**
 * The identity of a page's URL: its host without `www`, its path without a trailing slash, and its
 * query, so `https://www.example.com/a/` and `http://example.com/a` name one page. Two URLs with
 * one key are one document, under whichever URL was found first.
 */
export function pageKey(url: string): string {
  const parsed = new URL(url)
  const path = stripTrailingSlashes(normalizePath(parsed.pathname))
  return `${parsed.hostname.replace(/^www\./, '').toLowerCase()}:${parsed.port}${path}${parsed.search}`
}

/** The page a location names, resolved against `base`, when it is a page within the scope. */
export function scopedPage(
  location: string,
  scope: WebsiteScope,
  base = `${scope.site.origin}/`
): WebsitePage | null {
  const url = siteUrl(location, base, scope.site)
  if (!url) return null
  url.hash = ''
  for (const name of [...url.searchParams.keys()])
    if (TRACKING_PARAM.test(name)) url.searchParams.delete(name)
  const path = stripTrailingSlashes(normalizePath(url.pathname)) || '/'
  if (NON_PAGE_PATH.test(path) || !isUnderPath(path, scope.site.basePath)) return null
  if (scope.include.length && !scope.include.some((matches) => matches(path))) return null
  if (scope.exclude.some((matches) => matches(path))) return null
  if (!scope.robots.allows(`${url.pathname}${url.search}`)) return null
  return { url: url.toString(), path }
}

async function readSitemap(
  url: string,
  site: WebsiteSite,
  headers: Record<string, string>,
  retryOptions?: SecureFetchRetryOptions,
  pace?: SitePace
): Promise<{ xml: string; html: boolean } | null> {
  const resource = await fetchSiteResource(
    {
      url,
      site,
      headers,
      accept: 'application/xml, text/xml;q=0.9, */*;q=0.1',
      retryOptions,
      pace,
    },
    SITEMAP_MAX_BYTES
  )
  if (!resource) return null
  const html = /html/i.test(resource.headers.get('content-type') ?? '')
  if (resource.body[0] !== 0x1f || resource.body[1] !== 0x8b)
    return { xml: resource.body.toString('utf8'), html }
  try {
    const xml = gunzipSync(resource.body, { maxOutputLength: SITEMAP_MAX_DECOMPRESSED_BYTES })
    return { xml: xml.toString('utf8'), html }
  } catch {
    // A corrupt or oversized gzip is a sitemap that cannot be read, as an invalid one is.
    return { xml: '', html }
  }
}

/**
 * The sitemaps discovery starts from: a configured one, else those robots.txt declares on this
 * host, else the conventional `sitemap.xml` under the configured path and at the host root. A
 * configured or declared sitemap is expected to exist; only a guessed location may be missing.
 */
function rootSitemaps(
  scope: WebsiteScope,
  configured?: string
): { url: string; required: boolean }[] {
  const { site } = scope
  if (configured) return [{ url: configured, required: true }]
  const declared = scope.robots.sitemaps.flatMap((location) => {
    const url = siteUrl(location, `${site.origin}/`, site)
    return url ? [url.toString()] : []
  })
  const guessed = !declared.length
  return [
    ...new Set(guessed ? [`${site.baseUrl}/sitemap.xml`, `${site.origin}/sitemap.xml`] : declared),
  ].map((url) => ({ url, required: !guessed }))
}

/**
 * Discovers up to `limit` of the site's pages from its sitemaps, following sitemap indexes into
 * their children; reaching the limit with more pages listed reports the discovery as truncated.
 * A sitemap the site lists that cannot be read (a stale robots.txt entry, a child an index lists
 * that is gone) is skipped and the discovery reported as incomplete, since the sync cannot tell
 * its pages from deletions. Discovery fails only when it found no pages and some sitemap failed,
 * with {@link SitemapUnavailableError} when every failure was a missing or invalid sitemap.
 */
export async function discoverSitemapPages(
  scope: WebsiteScope,
  headers: Record<string, string>,
  { configuredSitemap, limit = MAX_SITEMAP_PAGES, retryOptions, pace }: SitemapDiscoveryOptions = {}
): Promise<WebsiteDiscovery> {
  const { site } = scope
  const pageLimit = Math.min(limit, MAX_SITEMAP_PAGES)
  const pages = new Map<string, WebsitePage>()
  const roots = rootSitemaps(scope, configuredSitemap)
  const queue = roots.slice(0, MAX_SITEMAP_DOCUMENTS)
  const enqueued = new Set(queue.map((sitemap) => sitemap.url))
  let truncated = roots.length > queue.length
  let full = false
  let failure: unknown
  let unavailable: SitemapUnavailableError | undefined
  const visit = (entry: SitemapEntry, base: string): boolean => {
    if (entry.kind === 'sitemap') {
      const child = siteUrl(entry.loc, base, site)?.toString()
      if (!child || enqueued.has(child)) return true
      if (enqueued.size >= MAX_SITEMAP_DOCUMENTS) truncated = true
      else {
        enqueued.add(child)
        queue.push({ url: child, required: true })
      }
      return true
    }
    const page = scopedPage(entry.loc, scope)
    const key = page && pageKey(page.url)
    if (!page || !key || pages.has(key)) return true
    if (pages.size >= pageLimit) {
      full = truncated = true
      return false
    }
    const modified = lastModified(entry.lastmod)
    pages.set(key, { ...page, ...(modified ? { lastModified: modified } : {}) })
    return true
  }
  for (let next = queue.shift(); next && !full; next = queue.shift()) {
    const { url, required } = next
    try {
      const sitemap = await readSitemap(url, site, headers, retryOptions, pace)
      const outcome = sitemap && readSitemapEntries(sitemap.xml, (entry) => visit(entry, url))
      if (outcome === 'stopped') truncated = true
      if (outcome === 'complete' || outcome === 'stopped') continue
      // A guessed location may be absent, or a page the site serves for any unknown path.
      if (!required && (!sitemap || sitemap.html)) continue
      unavailable ??= new SitemapUnavailableError(
        `Sitemap ${url} is unavailable or not a valid sitemap`
      )
    } catch (error) {
      if (retryOptions?.signal?.aborted) throw error
      failure ??= error
    }
  }
  if (pages.size === 0 && (failure || unavailable)) throw failure ?? unavailable
  return { pages: [...pages.values()], truncated, incomplete: Boolean(failure || unavailable) }
}
