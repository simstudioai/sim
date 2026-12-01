import { gunzipSync } from 'node:zlib'
import { Parser } from 'htmlparser2'
import type { SecureFetchRetryOptions } from '@/lib/knowledge/documents/secure-fetch.server'
import { normalizePath, type RobotsPolicy } from '@/connectors/website/robots'
import {
  fetchSiteResource,
  isUnderPath,
  siteUrl,
  type WebsiteSite,
} from '@/connectors/website/site'

/** Bytes read from one sitemap, compressed or not. */
const SITEMAP_MAX_BYTES = 5 * 1024 * 1024
/** Decompressed ceiling of a gzipped sitemap. */
const SITEMAP_MAX_DECOMPRESSED_BYTES = 50 * 1024 * 1024

/** Sitemap documents read in one discovery, bounding a hostile or huge sitemap index. */
const MAX_SITEMAP_DOCUMENTS = 20

/**
 * Pages accumulated across every sitemap read. Reaching it truncates the listing, which the
 * caller must report so deletion reconciliation never treats unlisted pages as removed.
 */
const MAX_SITEMAP_PAGES = 50_000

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

/** The pages one sitemap discovery found, and whether it stopped before the sitemaps ran out. */
export interface WebsiteDiscovery {
  pages: WebsitePage[]
  /** The sitemaps listed more pages than one discovery reads. */
  truncated: boolean
}

interface SitemapDiscoveryOptions {
  /** A sitemap on the site's host to read instead of the discovered ones. */
  configuredSitemap?: string
  /** Pages to discover before stopping. */
  limit?: number
  retryOptions?: SecureFetchRetryOptions
}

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
 * The entries of a sitemap or sitemap index, read in one linear pass with a streaming XML parser,
 * so CDATA, entities and namespace prefixes are handled and a malformed document cannot cost more
 * than its length. Only an entry's own `<loc>` and `<lastmod>` count, never those of extensions
 * nested inside it such as `<image:loc>`. `null` when the document is not a complete sitemap: an
 * HTML page, another document, or one cut off or left unbalanced.
 */
function sitemapEntries(xml: string): SitemapEntry[] | null {
  const entries: SitemapEntry[] = []
  let root: string | undefined
  let depth = 0
  let closed = false
  let implied = false
  let entry: { value: SitemapEntry; depth: number } | undefined
  let field: { name: 'loc' | 'lastmod'; depth: number } | undefined
  let text = ''
  const parser = new Parser(
    {
      onopentag(name) {
        const element = localName(name)
        depth++
        if (depth === 1) root = element
        if (depth === 2 && (element === 'url' || element === 'sitemap'))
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
          if (entry.value.loc) entries.push(entry.value)
          entry = undefined
        }
        depth--
        if (depth === 0) closed = true
      },
    },
    { xmlMode: true, decodeEntities: true, recognizeCDATA: true }
  )
  parser.write(xml)
  parser.end()
  return closed && !implied && (root === 'urlset' || root === 'sitemapindex') ? entries : null
}

/** The page a sitemap location names, when it is a page within the configured scope. */
export function scopedPage(location: string, scope: WebsiteScope): WebsitePage | null {
  const url = siteUrl(location, `${scope.site.origin}/`, scope.site)
  if (!url) return null
  url.hash = ''
  const path = normalizePath(url.pathname).replace(/\/+$/, '') || '/'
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
  retryOptions?: SecureFetchRetryOptions
): Promise<{ xml: string; html: boolean } | null> {
  const resource = await fetchSiteResource(
    url,
    site,
    headers,
    'application/xml, text/xml;q=0.9, */*;q=0.1',
    SITEMAP_MAX_BYTES,
    retryOptions
  )
  if (!resource) return null
  const gzipped = resource.body[0] === 0x1f && resource.body[1] === 0x8b
  return {
    xml: (gzipped
      ? gunzipSync(resource.body, { maxOutputLength: SITEMAP_MAX_DECOMPRESSED_BYTES })
      : resource.body
    ).toString('utf8'),
    html: /html/i.test(resource.contentType),
  }
}

/**
 * The sitemaps discovery starts from: a configured one, else those robots.txt declares on this
 * host, else the conventional `sitemap.xml` under the configured path and at the host root. A
 * configured or declared sitemap must exist; only a guessed location may be missing.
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
 * A configured sitemap or a child an index lists must exist: skipping one would hand the sync a
 * listing short of that sitemap's pages, which it cannot tell from deletions.
 */
export async function discoverSitemapPages(
  scope: WebsiteScope,
  headers: Record<string, string>,
  { configuredSitemap, limit = MAX_SITEMAP_PAGES, retryOptions }: SitemapDiscoveryOptions = {}
): Promise<WebsiteDiscovery> {
  const { site } = scope
  const pages = new Map<string, WebsitePage>()
  const queue = rootSitemaps(scope, configuredSitemap)
  const visited = new Set<string>()
  let truncated = false
  let documents = 0
  while (queue.length && !truncated) {
    const next = queue.shift()
    if (!next || visited.has(next.url)) continue
    visited.add(next.url)
    if (++documents > MAX_SITEMAP_DOCUMENTS)
      throw new Error(
        `The site's sitemaps span more than ${MAX_SITEMAP_DOCUMENTS} documents. Configure a sitemap URL that lists the pages to sync.`
      )
    const sitemap = await readSitemap(next.url, site, headers, retryOptions)
    const entries = sitemap === null ? null : sitemapEntries(sitemap.xml)
    if (entries === null) {
      /** A guessed location may be absent, or a page the site serves for any unknown path. */
      if (!next.required && (sitemap === null || sitemap.html)) continue
      throw new Error(`Sitemap ${next.url} is unavailable or not a valid sitemap`)
    }
    for (const entry of entries) {
      if (entry.kind === 'sitemap') {
        const child = siteUrl(entry.loc, next.url, site)
        if (child) queue.push({ url: child.toString(), required: true })
        continue
      }
      const page = scopedPage(entry.loc, scope)
      if (!page || pages.has(page.url)) continue
      if (pages.size >= Math.min(limit, MAX_SITEMAP_PAGES)) {
        truncated = true
        break
      }
      const modified = lastModified(entry.lastmod)
      pages.set(page.url, { ...page, ...(modified ? { lastModified: modified } : {}) })
    }
  }
  return { pages: [...pages.values()], truncated }
}
