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
import { extractPageText } from '@/connectors/website/page'
import { ALLOW_ALL_ROBOTS, parseRobots } from '@/connectors/website/robots'
import {
  fetchSiteResource,
  parseRequestHeader,
  pathPatterns,
  resolveSite,
  siteUrl,
} from '@/connectors/website/site'
import {
  discoverSitemapPages,
  scopedPage,
  type WebsitePage,
  type WebsiteScope,
} from '@/connectors/website/sitemap'

const logger = createLogger('WebsiteConnector')

/** Documents returned per `listDocuments` call. */
const DOCS_PER_PAGE = 50

/** Bytes read from one page; a larger page is recorded as skipped rather than truncated. */
const PAGE_MAX_BYTES = 2 * 1024 * 1024
const ROBOTS_MAX_BYTES = 512 * 1024

/** What one sync reads once and every page read reuses: the scope and its request headers. */
interface WebsiteSession {
  scope: WebsiteScope
  headers: Record<string, string>
}

interface WebsiteListing {
  pages: WebsitePage[]
  byUrl: Map<string, WebsitePage>
  /**
   * Rebuilt for a sync resuming from a cursor. Its offsets may not line up with the listing the
   * cursor came from, so this sync's listing cannot prove a page was removed.
   */
  resumed: boolean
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
 * The sync's scope, built once per sync: the site, its path rules and its robots.txt. A missing
 * robots.txt allows everything; any other failure fails the sync, since guessing would either
 * crawl what the site forbids or drop every page.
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
  const robots = await fetchSiteResource(
    `${site.origin}/robots.txt`,
    site,
    headers,
    'text/plain',
    ROBOTS_MAX_BYTES,
    retryOptions
  )
  const session: WebsiteSession = {
    headers,
    scope: {
      site,
      robots: robots ? parseRobots(robots.body.toString('utf8')) : ALLOW_ALL_ROBOTS,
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
      const maxPages = resolveMaxPages(sourceConfig.maxPages)
      const { pages, truncated } = await discoverSitemapPages(scope, headers, {
        configuredSitemap: configuredSitemap(sourceConfig.sitemapUrl, scope),
        limit: maxPages,
      })
      // An empty listing would reconcile every stored page away, so fail instead.
      if (pages.length === 0)
        throw new Error('No pages found in the site’s sitemaps within the configured scope')
      if (truncated && syncContext) {
        syncContext.listingCapped = true
        logger.info('Website page listing capped', { listed: pages.length, maxPages })
      }
      /** URL order keeps offsets stable across listings of an unchanged site. */
      pages.sort((left, right) => compareStrings(left.url, right.url))
      listing = {
        pages,
        byUrl: new Map(pages.map((page) => [page.url, page])),
        resumed: Boolean(cursor),
      }
      if (syncContext) syncContext[LISTING_KEY] = listing
    }
    const offset = cursor ? Number(cursor) : 0
    const slice = listing.pages.slice(offset, offset + DOCS_PER_PAGE)
    const next = offset + slice.length
    return {
      documents: slice.map(pageToStub),
      nextCursor: next < listing.pages.length ? String(next) : undefined,
      hasMore: next < listing.pages.length,
      ...(listing.resumed ? { reconciliationSafe: false } : {}),
    }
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
        page.url,
        scope.site,
        headers,
        'text/html, application/xhtml+xml;q=0.9',
        PAGE_MAX_BYTES,
        undefined,
        (target) => scopedPage(target.toString(), scope) !== null
      )
    } catch (error) {
      if (!isPayloadSizeLimitError(error)) throw error
      return markSkipped(pageToStub(page), sizeLimitSkipReason(PAGE_MAX_BYTES))
    }
    if (!resource) return withdrawn(page, 'The page no longer exists on the site')
    if (!/html/i.test(resource.contentType))
      return withdrawn(page, 'The URL serves a file, not an HTML page')
    let extracted: ReturnType<typeof extractPageText>
    try {
      extracted = extractPageText(resource.body.toString('utf8'))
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
    try {
      const { scope, headers } = await openSession(
        accessToken,
        sourceConfig,
        undefined,
        VALIDATE_RETRY_OPTIONS
      )
      const { pages } = await discoverSitemapPages(scope, headers, {
        configuredSitemap: configuredSitemap(sourceConfig.sitemapUrl, scope),
        limit: 1,
        retryOptions: VALIDATE_RETRY_OPTIONS,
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
