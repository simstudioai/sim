import { gunzipSync } from 'node:zlib'
import { Parser } from 'htmlparser2'
import type { SecureFetchRetryOptions } from '@/lib/knowledge/documents/secure-fetch.server'
import type { RobotsPolicy } from '@/connectors/website/robots'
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

/**
 * The entries of a sitemap or sitemap index, read in one linear pass with a streaming XML parser,
 * so CDATA, entities and namespace prefixes are handled and a malformed document cannot cost more
 * than its length. `null` when the document is not a sitemap at all (an HTML error page, say).
 */
function sitemapEntries(xml: string): SitemapEntry[] | null {
  const entries: SitemapEntry[] = []
  let root: string | undefined
  let entry: SitemapEntry | undefined
  let field: 'loc' | 'lastmod' | undefined
  let text = ''
  const parser = new Parser(
    {
      onopentag(name) {
        const element = localName(name)
        root ??= element
        if (element === 'url' || element === 'sitemap') entry = { kind: element, loc: '' }
        else if (entry && (element === 'loc' || element === 'lastmod')) {
          field = element
          text = ''
        }
      },
      ontext(data) {
        if (field) text += data
      },
      onclosetag(name) {
        const element = localName(name)
        if (entry && field && element === field) {
          entry[field] = text.trim()
          field = undefined
        } else if (entry && element === entry.kind) {
          if (entry.loc) entries.push(entry)
          entry = undefined
        }
      },
    },
    { xmlMode: true, decodeEntities: true, recognizeCDATA: true }
  )
  parser.write(xml)
  parser.end()
  return root === 'urlset' || root === 'sitemapindex' ? entries : null
}

/** The page a sitemap location names, when it is a page within the configured scope. */
export function scopedPage(location: string, scope: WebsiteScope): WebsitePage | null {
  const url = siteUrl(location, `${scope.site.origin}/`, scope.site)
  if (!url) return null
  url.hash = ''
  const path = url.pathname.replace(/\/+$/, '') || '/'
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
): Promise<string | null> {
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
  return (
    gzipped
      ? gunzipSync(resource.body, { maxOutputLength: SITEMAP_MAX_DECOMPRESSED_BYTES })
      : resource.body
  ).toString('utf8')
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
    const xml = await readSitemap(next.url, site, headers, retryOptions)
    const entries = xml === null ? null : sitemapEntries(xml)
    if (entries === null) {
      if (next.required) throw new Error(`Sitemap ${next.url} is unavailable or not a sitemap`)
      continue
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
      const lastModified = Date.parse(entry.lastmod ?? '')
      pages.set(page.url, {
        ...page,
        ...(Number.isFinite(lastModified)
          ? { lastModified: new Date(lastModified).toISOString() }
          : {}),
      })
    }
  }
  return { pages: [...pages.values()], truncated }
}
