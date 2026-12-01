import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { compareStrings } from '@sim/utils/string'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import { isHtmlComplexityError } from '@/lib/file-parsers/html-parser'
import type { SecureFetchRetryOptions } from '@/lib/knowledge/documents/secure-fetch.server'
import { VALIDATE_RETRY_OPTIONS } from '@/lib/knowledge/documents/utils'
import type { ConnectorConfig, ExternalDocument, ExternalDocumentList } from '@/connectors/types'
import {
  computeContentHash,
  markSkipped,
  parseTagDate,
  sizeLimitSkipReason,
} from '@/connectors/utils'
import { type CrawledPage, crawlSitePages } from '@/connectors/website/crawl'
import {
  WEBSITE_DEFAULT_MAX_DEPTH,
  WEBSITE_DEFAULT_MAX_PAGES,
  WEBSITE_MAX_DEPTH_LIMIT,
  WEBSITE_MAX_PAGES_LIMIT,
  websiteConnectorMeta,
} from '@/connectors/website/meta'
import { decodePage, extractPageText, robotsDirectives } from '@/connectors/website/page'
import { ALLOW_ALL_ROBOTS, parseRobots } from '@/connectors/website/robots'
import {
  fetchRobotsText,
  fetchSiteResource,
  parseRequestHeader,
  pathPatterns,
  resolveSite,
  siteUrl,
} from '@/connectors/website/site'
import {
  discoverSitemapPages,
  scopedPage,
  type WebsiteDiscovery,
  type WebsitePage,
  type WebsiteScope,
} from '@/connectors/website/sitemap'

const logger = createLogger('WebsiteConnector')

/** Documents returned per `listDocuments` call. */
const DOCS_PER_PAGE = 50

/** Bytes read from one page; a larger page is recorded as skipped rather than truncated. */
const PAGE_MAX_BYTES = 2 * 1024 * 1024

/** Whole-validation deadline: validation runs inside a request, which a slow site must not hold. */
const VALIDATE_DEADLINE_MS = 20_000

/** Wall-clock one crawl may spend discovering pages; what it found by then still syncs. */
const CRAWL_DEADLINE_MS = 120_000

/**
 * What one sync reads once and every page read reuses: the scope, its request headers, and the
 * pace robots.txt asks page requests to keep.
 */
interface WebsiteSession {
  scope: WebsiteScope
  headers: Record<string, string>
  /** The Crawl-delay robots.txt asks for, which every page request, retries included, keeps. */
  crawlDelayMs: number
  pace: (signal?: AbortSignal) => Promise<void>
}

/**
 * Spaces calls at least `delayMs` apart, in the order they ask, however many run at once: the
 * Crawl-delay a site requests, applied to every page request of the sync.
 */
function pacer(delayMs: number): (signal?: AbortSignal) => Promise<void> {
  let nextSlot = 0
  return async (signal) => {
    signal?.throwIfAborted()
    if (!delayMs) return
    const now = Date.now()
    const slot = Math.max(now, nextSlot)
    nextSlot = slot + delayMs
    if (slot <= now) return
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer)
        reject(signal?.reason)
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort)
        resolve()
      }, slot - now)
      signal?.addEventListener('abort', abort, { once: true })
    })
  }
}

type DiscoveryMode = 'auto' | 'sitemap' | 'links'

function discoveryMode(value: unknown): DiscoveryMode {
  return value === 'sitemap' || value === 'links' ? value : 'auto'
}

interface WebsiteListing {
  /** Sorted by URL: a cursor is the last URL listed, so a listing rebuilt to resume picks up there. */
  pages: WebsitePage[]
  byUrl: Map<string, WebsitePage>
}

const SESSION_KEY = 'websiteSession'
const LISTING_KEY = 'websiteListing'

/** The configured page cap: a positive whole number, `undefined` when unset, `null` when invalid. */
function parseMaxPages(value: unknown): number | null | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

function resolveMaxPages(value: unknown): number {
  return Math.min(parseMaxPages(value) ?? WEBSITE_DEFAULT_MAX_PAGES, WEBSITE_MAX_PAGES_LIMIT)
}

/** How many links from the website URL a crawl reads; `null` when the setting is invalid. */
function parseMaxDepth(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return WEBSITE_DEFAULT_MAX_DEPTH
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0
    ? Math.min(parsed, WEBSITE_MAX_DEPTH_LIMIT)
    : null
}

/**
 * A listed page this read deliberately leaves out: recorded as skipped and replacing whatever was
 * indexed before, so a page that disappears or opts out of indexing stops being searchable.
 */
function withdrawn(page: WebsitePage, reason: string): ExternalDocument {
  return { ...markSkipped(pageToStub(page), reason), skippedExistingDisposition: 'replace' }
}

/**
 * The sync's scope, built once per sync: the site, its path rules and its robots.txt. An
 * unavailable robots.txt allows everything; any other failure fails the sync, since guessing would
 * either crawl what the site forbids or drop every page.
 */
async function openSession(
  accessToken: string,
  sourceConfig: Record<string, unknown>,
  syncContext?: Record<string, unknown>,
  retryOptions?: SecureFetchRetryOptions
): Promise<WebsiteSession> {
  const cached = syncContext?.[SESSION_KEY] as WebsiteSession | undefined
  if (cached) return cached
  const site = resolveSite(sourceConfig.siteUrl)
  const headers = parseRequestHeader(accessToken ?? '')
  const robots = await fetchRobotsText({ site, headers, retryOptions })
  const policy = robots === null ? ALLOW_ALL_ROBOTS : parseRobots(robots)
  const session: WebsiteSession = {
    headers,
    crawlDelayMs: policy.crawlDelayMs,
    pace: pacer(policy.crawlDelayMs),
    scope: {
      site,
      robots: policy,
      include: pathPatterns(sourceConfig.includePaths),
      exclude: pathPatterns(sourceConfig.excludePaths),
    },
  }
  if (syncContext) syncContext[SESSION_KEY] = session
  return session
}

/** The configured sitemap URL, which must sit on the site's own host. */
function configuredSitemap(value: unknown, scope: WebsiteScope): string | undefined {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return undefined
  const url = siteUrl(raw, `${scope.site.origin}/`, scope.site)
  if (!url) throw new Error('Sitemap URL must be a URL on the website’s host')
  return url.toString()
}

/**
 * The listing stub for a page. A sitemap `<lastmod>` is the change indicator, so an unchanged
 * page is never fetched. Without one the hash names only the URL, which never equals a stored
 * content hash: the page is fetched each sync and `getDocument`'s content hash decides whether
 * anything is rewritten.
 */
function pageToStub(page: WebsitePage): ExternalDocument {
  return {
    externalId: page.url,
    title: page.path === '/' ? page.url : page.path,
    content: '',
    contentDeferred: true,
    mimeType: 'text/plain',
    sourceUrl: page.url,
    contentHash: page.lastModified
      ? `website:${page.url}:${page.lastModified}`
      : page.contentHash
        ? `website:${page.url}:${page.contentHash}`
        : `website:${page.url}`,
    metadata: {
      section: page.path.split('/').filter(Boolean)[0],
      lastModified: page.lastModified,
    },
  }
}

/**
 * Holds a discovery as this sync's listing, sorted by URL, and reports what it could not prove
 * to the engine: a truncated discovery caps the listing, an incomplete one makes absence from it
 * no evidence of deletion. Either way the pages it did find still sync.
 */
function holdListing(
  { pages, truncated, incomplete }: WebsiteDiscovery,
  syncContext?: Record<string, unknown>
): WebsiteListing {
  if (truncated && syncContext) {
    syncContext.listingCapped = true
    logger.info('Website page listing capped', { listed: pages.length })
  }
  if (incomplete && syncContext) {
    syncContext.reconciliationUnsafe = true
    logger.warn('Website listing is incomplete', { listed: pages.length })
  }
  pages.sort((left, right) => compareStrings(left.url, right.url))
  const listing = { pages, byUrl: new Map(pages.map((page) => [page.url, page])) }
  if (syncContext) syncContext[LISTING_KEY] = listing
  return listing
}

/**
 * The listing's next page after `cursor`, the last URL a previous page ended on. Keyed by URL
 * rather than offset, a listing rebuilt to resume a sync picks up where the last one stopped even
 * if pages were added or removed before it, so the resumed listing stays fit for reconciliation.
 */
function listingPage(listing: WebsiteListing, cursor?: string): ExternalDocumentList {
  const start = cursor ? listing.pages.findIndex((page) => compareStrings(page.url, cursor) > 0) : 0
  const offset = start === -1 ? listing.pages.length : start
  const slice = listing.pages.slice(offset, offset + DOCS_PER_PAGE)
  const hasMore = offset + slice.length < listing.pages.length
  return {
    documents: slice.map(pageToStub),
    nextCursor: hasMore ? slice[slice.length - 1]?.url : undefined,
    hasMore,
  }
}

interface PageRead extends CrawledPage {
  document: ExternalDocument
}

/**
 * Reads one page: its document (with text, or recorded as withdrawn or skipped), whether it
 * belongs in a crawl's listing, and the links a crawl may follow from it. A redirect may not leave
 * the scope, and requests keep the pace the site's robots.txt asks for. `retryOptions.signal`,
 * when given, bounds the wait for that pace as well as the request.
 */
async function readPage(
  session: WebsiteSession,
  page: WebsitePage,
  retryOptions?: SecureFetchRetryOptions,
  scope = session.scope
): Promise<PageRead> {
  const { headers } = session
  const unlisted = (document: ExternalDocument): PageRead => ({
    document,
    listed: false,
    links: [],
  })
  const unreadable = (document: ExternalDocument): PageRead => ({
    ...unlisted(document),
    unreadable: true,
  })
  let resource: Awaited<ReturnType<typeof fetchSiteResource>>
  let finalUrl = page.url
  await session.pace(retryOptions?.signal)
  try {
    resource = await fetchSiteResource(
      {
        url: page.url,
        site: scope.site,
        headers,
        accept: 'text/html, application/xhtml+xml;q=0.9',
        retryOptions: session.crawlDelayMs
          ? {
              ...retryOptions,
              initialDelayMs: Math.max(retryOptions?.initialDelayMs ?? 1000, session.crawlDelayMs),
            }
          : retryOptions,
      },
      PAGE_MAX_BYTES,
      (target) => {
        if (scopedPage(target.toString(), scope) === null) return false
        finalUrl = target.toString()
        return true
      }
    )
  } catch (error) {
    if (!isPayloadSizeLimitError(error)) throw error
    return unreadable(markSkipped(pageToStub(page), sizeLimitSkipReason(PAGE_MAX_BYTES)))
  }
  if (!resource) return unlisted(withdrawn(page, 'The page no longer exists on the site'))
  const contentType = resource.headers.get('content-type') ?? ''
  if (!/html/i.test(contentType))
    return unlisted(withdrawn(page, 'The URL serves a file, not an HTML page'))
  const header = robotsDirectives(resource.headers.get('x-robots-tag'))
  let extracted: ReturnType<typeof extractPageText>
  try {
    extracted = extractPageText(decodePage(resource.body, contentType))
  } catch (error) {
    // Markup past the parser's limits, or nesting deep enough to exhaust the walk's stack.
    if (!isHtmlComplexityError(error) && !(error instanceof RangeError)) throw error
    return unreadable(withdrawn(page, 'The page is too complex to read'))
  }
  const { title, text, noindex, baseHref } = extracted
  const links = header.nofollow ? [] : extracted.links
  let base = finalUrl
  try {
    if (baseHref) base = new URL(baseHref, finalUrl).toString()
  } catch {}
  // A page that opts out of indexing is not listed, but a crawl may still follow its links.
  if (noindex || header.noindex)
    return {
      document: withdrawn(page, 'The page asks not to be indexed'),
      listed: false,
      links,
      base,
    }
  if (!text.trim())
    return { document: withdrawn(page, 'The page has no text content'), listed: false, links, base }
  const contentHash = await computeContentHash(text)
  const stub = pageToStub(page)
  return {
    listed: true,
    contentHash,
    links,
    base,
    document: {
      ...stub,
      title: title || stub.title,
      content: text,
      contentDeferred: false,
      contentHash: page.lastModified ? stub.contentHash : `website:${page.url}:${contentHash}`,
    },
  }
}

/** Discovers a site's pages by following its links, each page read once and in scope. */
function crawlDiscovery(session: WebsiteSession, sourceConfig: Record<string, unknown>) {
  return crawlSitePages(
    session.scope,
    (page, signal, within) => readPage(session, page, { signal }, within),
    {
      maxPages: resolveMaxPages(sourceConfig.maxPages),
      maxDepth: parseMaxDepth(sourceConfig.maxDepth) ?? WEBSITE_DEFAULT_MAX_DEPTH,
      signal: AbortSignal.timeout(CRAWL_DEADLINE_MS),
    }
  )
}

/** Discovers website pages and reads their text within the configured scope. */
export const websiteConnector: ConnectorConfig = {
  ...websiteConnectorMeta,

  listDocuments: async (
    accessToken: string,
    sourceConfig: Record<string, unknown>,
    cursor?: string,
    syncContext?: Record<string, unknown>
  ): Promise<ExternalDocumentList> => {
    let listing = syncContext?.[LISTING_KEY] as WebsiteListing | undefined
    if (!listing) {
      const session = await openSession(accessToken, sourceConfig, syncContext)
      const { scope, headers } = session
      const mode = discoveryMode(sourceConfig.discovery)
      let discovery =
        mode === 'links'
          ? await crawlDiscovery(session, sourceConfig)
          : await discoverSitemapPages(scope, headers, {
              configuredSitemap: configuredSitemap(sourceConfig.sitemapUrl, scope),
              limit: resolveMaxPages(sourceConfig.maxPages),
            })
      if (mode === 'auto' && discovery.pages.length === 0 && !discovery.incomplete)
        discovery = await crawlDiscovery(session, sourceConfig)
      // An empty listing would reconcile every stored page away, so fail instead.
      if (discovery.pages.length === 0)
        throw new Error(
          mode === 'sitemap'
            ? 'No pages found in the site’s sitemaps within the configured scope'
            : 'No pages found in the site’s sitemaps or by following its links within the configured scope'
        )
      listing = holdListing(discovery, syncContext)
    }
    return listingPage(listing, cursor)
  },

  getDocument: async (
    accessToken: string,
    sourceConfig: Record<string, unknown>,
    externalId: string,
    syncContext?: Record<string, unknown>
  ): Promise<ExternalDocument | null> => {
    const session = await openSession(accessToken, sourceConfig, syncContext)
    const listed = (syncContext?.[LISTING_KEY] as WebsiteListing | undefined)?.byUrl.get(externalId)
    // A page this sync did not list must still pass the current scope before it is read.
    const page = listed ?? scopedPage(externalId, session.scope)
    if (!page) return null
    return (await readPage(session, page)).document
  },

  validateConfig: async (
    accessToken: string,
    sourceConfig: Record<string, unknown>
  ): Promise<{ valid: boolean; error?: string }> => {
    if (parseMaxPages(sourceConfig.maxPages) === null)
      return { valid: false, error: 'Max Pages must be a positive whole number' }
    if (parseMaxDepth(sourceConfig.maxDepth) === null)
      return { valid: false, error: 'Max Link Depth must be a positive whole number' }
    const retryOptions = {
      ...VALIDATE_RETRY_OPTIONS,
      signal: AbortSignal.timeout(VALIDATE_DEADLINE_MS),
    }
    try {
      const session = await openSession(accessToken, sourceConfig, undefined, retryOptions)
      const { scope, headers } = session
      const mode = discoveryMode(sourceConfig.discovery)
      const { pages } =
        mode === 'links'
          ? { pages: [] }
          : await discoverSitemapPages(scope, headers, {
              configuredSitemap: configuredSitemap(sourceConfig.sitemapUrl, scope),
              limit: 1,
              retryOptions,
            })
      if (pages.length === 0 && mode !== 'sitemap') {
        // The crawl reads pages the way a sync does, within the configured limits, and stops at
        // the first page it would list.
        const crawl = await crawlSitePages(
          scope,
          (page, _signal, within) => readPage(session, page, retryOptions, within),
          {
            maxPages: resolveMaxPages(sourceConfig.maxPages),
            maxDepth: parseMaxDepth(sourceConfig.maxDepth) ?? WEBSITE_DEFAULT_MAX_DEPTH,
            signal: retryOptions.signal,
            maxListed: 1,
          }
        )
        // A crawl the deadline stopped before it found a page says nothing about the site.
        if (!crawl.pages.length) retryOptions.signal.throwIfAborted()
        return crawl.pages.length
          ? { valid: true }
          : {
              valid: false,
              error: `${scope.site.baseUrl} has no sitemap, and following its links found no page with text within the configured paths`,
            }
      }
      if (pages.length === 0)
        return {
          valid: false,
          error: scope.robots.allows(scope.site.basePath || '/')
            ? `No pages found in the sitemaps of ${scope.site.baseUrl} within the configured paths. The site must publish a sitemap.xml or declare one in robots.txt.`
            : `robots.txt does not allow crawling ${scope.site.baseUrl}`,
        }
      return { valid: true }
    } catch (error) {
      if (retryOptions.signal.aborted)
        return {
          valid: false,
          error: `The website did not answer within ${VALIDATE_DEADLINE_MS / 1000} seconds`,
        }
      return { valid: false, error: getErrorMessage(error, 'Failed to reach the website') }
    }
  },

  mapTags: (metadata: Record<string, unknown>): Record<string, unknown> => {
    const result: Record<string, unknown> = {}
    if (typeof metadata.section === 'string' && metadata.section) result.section = metadata.section
    const lastModified = parseTagDate(metadata.lastModified)
    if (lastModified) result.lastModified = lastModified
    return result
  },
}
