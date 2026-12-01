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
import {
  WEBSITE_DEFAULT_MAX_PAGES,
  WEBSITE_MAX_PAGES_LIMIT,
  websiteConnectorMeta,
} from '@/connectors/website/meta'
import { decodePage, extractPageText, robotsHeaderNoindex } from '@/connectors/website/page'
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

/** What one sync reads once and every page read reuses: the scope and its request headers. */
interface WebsiteSession {
  scope: WebsiteScope
  headers: Record<string, string>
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
  const session: WebsiteSession = {
    headers,
    scope: {
      site,
      robots: robots === null ? ALLOW_ALL_ROBOTS : parseRobots(robots),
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

/** Discovers website pages from sitemaps and reads their text within the configured scope. */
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
      const { scope, headers } = await openSession(accessToken, sourceConfig, syncContext)
      const discovery = await discoverSitemapPages(scope, headers, {
        configuredSitemap: configuredSitemap(sourceConfig.sitemapUrl, scope),
        limit: resolveMaxPages(sourceConfig.maxPages),
      })
      // An empty listing would reconcile every stored page away, so fail instead.
      if (discovery.pages.length === 0)
        throw new Error('No pages found in the site’s sitemaps within the configured scope')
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
    const { scope, headers } = await openSession(accessToken, sourceConfig, syncContext)
    const listed = (syncContext?.[LISTING_KEY] as WebsiteListing | undefined)?.byUrl.get(externalId)
    // A page this sync did not list must still pass the current scope before it is read.
    const page = listed ?? scopedPage(externalId, scope)
    if (!page) return null
    let resource: Awaited<ReturnType<typeof fetchSiteResource>>
    try {
      resource = await fetchSiteResource(
        {
          url: page.url,
          site: scope.site,
          headers,
          accept: 'text/html, application/xhtml+xml;q=0.9',
        },
        PAGE_MAX_BYTES,
        (target) => scopedPage(target.toString(), scope) !== null
      )
    } catch (error) {
      if (!isPayloadSizeLimitError(error)) throw error
      return markSkipped(pageToStub(page), sizeLimitSkipReason(PAGE_MAX_BYTES))
    }
    if (!resource) return withdrawn(page, 'The page no longer exists on the site')
    const contentType = resource.headers.get('content-type') ?? ''
    if (!/html/i.test(contentType))
      return withdrawn(page, 'The URL serves a file, not an HTML page')
    if (robotsHeaderNoindex(resource.headers.get('x-robots-tag')))
      return withdrawn(page, 'The page asks not to be indexed')
    let extracted: ReturnType<typeof extractPageText>
    try {
      extracted = extractPageText(decodePage(resource.body, contentType))
    } catch (error) {
      // Markup past the parser's limits, or nesting deep enough to exhaust the walk's stack.
      if (!isHtmlComplexityError(error) && !(error instanceof RangeError)) throw error
      return withdrawn(page, 'The page is too complex to read')
    }
    const { title, text, noindex } = extracted
    if (noindex) return withdrawn(page, 'The page asks not to be indexed')
    if (!text.trim()) return withdrawn(page, 'The page has no text content')
    const stub = pageToStub(page)
    return {
      ...stub,
      title: title || stub.title,
      content: text,
      contentDeferred: false,
      contentHash: page.lastModified
        ? stub.contentHash
        : `website:${page.url}:${await computeContentHash(text)}`,
    }
  },

  validateConfig: async (
    accessToken: string,
    sourceConfig: Record<string, unknown>
  ): Promise<{ valid: boolean; error?: string }> => {
    if (parseMaxPages(sourceConfig.maxPages) === null)
      return { valid: false, error: 'Max Pages must be a positive whole number' }
    const retryOptions = {
      ...VALIDATE_RETRY_OPTIONS,
      signal: AbortSignal.timeout(VALIDATE_DEADLINE_MS),
    }
    try {
      const { scope, headers } = await openSession(
        accessToken,
        sourceConfig,
        undefined,
        retryOptions
      )
      const { pages } = await discoverSitemapPages(scope, headers, {
        configuredSitemap: configuredSitemap(sourceConfig.sitemapUrl, scope),
        limit: 1,
        retryOptions,
      })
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
