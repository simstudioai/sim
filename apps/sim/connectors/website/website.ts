import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { compareStrings } from '@sim/utils/string'
import { z } from 'zod'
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
import { type CrawledPage, type CrawlFrontier, crawlSitePages } from '@/connectors/website/crawl'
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
  RedirectOutOfScopeError,
  resolveSite,
  type SitePace,
  sitePace,
  siteUrl,
} from '@/connectors/website/site'
import {
  discoverSitemapPages,
  pageKey,
  SitemapUnavailableError,
  scopedPage,
  type WebsiteDiscovery,
  type WebsitePage,
  type WebsiteScope,
} from '@/connectors/website/sitemap'

const logger = createLogger('WebsiteConnector')

/** Documents returned per `listDocuments` call. */
const DOCS_PER_PAGE = 50

const PAGE_ACCEPT = 'text/html, application/xhtml+xml;q=0.9'

/** Bytes read from one page; a larger page is recorded as skipped rather than truncated. */
const PAGE_MAX_BYTES = 2 * 1024 * 1024

/** Whole-validation deadline: validation runs inside a request, which a slow site must not hold. */
const VALIDATE_DEADLINE_MS = 20_000

/**
 * Wall-clock one listing call spends crawling before it returns what it found with a cursor to
 * resume from, so a crawl the site's Crawl-delay slows reaches the whole site over later calls.
 */
const CRAWL_SLICE_MS = 120_000

/**
 * Text a crawl slice hands the sync with its listing, so a page it just read is not fetched again;
 * pages past it are listed for the sync to read itself.
 */
const CRAWL_SLICE_TEXT_BYTES = 16 * 1024 * 1024

/**
 * Longest crawl cursor, inside the 512 KiB a listing checkpoint keeps. A longer frontier ends the
 * crawl as capped, like `maxPages`.
 */
const CRAWL_CURSOR_MAX_CHARS = 480 * 1024

const CRAWL_CURSOR_PREFIX = 'crawl:'

/** What one sync reads once and every page read reuses: the scope, its headers and its pace. */
interface WebsiteSession {
  scope: WebsiteScope
  headers: Record<string, string>
  /** The pace robots.txt's Crawl-delay asks every request after robots.txt to keep. */
  pace: SitePace
  /** Cached probe; see {@link siteRedirectsAway}. */
  siteRedirectsAway?: Promise<boolean>
}

/**
 * Whether the configured site URL itself now redirects out of the scope: a sign-in, maintenance
 * or consent wall in front of the whole site rather than one moved page. Read at most once a sync,
 * the first time a page redirects out of the scope.
 */
function siteRedirectsAway(
  session: WebsiteSession,
  retryOptions?: SecureFetchRetryOptions
): Promise<boolean> {
  const { scope } = session
  session.siteRedirectsAway ??= fetchSiteResource(
    {
      url: scope.site.baseUrl,
      site: scope.site,
      headers: session.headers,
      accept: PAGE_ACCEPT,
      retryOptions,
      pace: session.pace,
    },
    PAGE_MAX_BYTES,
    // Any path the site serves from counts, except one the configuration excludes, such as a
    // sign-in page: a wall redirecting there still leaves every page out of scope.
    (target) => scopedPage(target.toString(), { ...scope, include: [] }) !== null
  ).then(
    () => false,
    (error) => {
      if (error instanceof RedirectOutOfScopeError) return true
      if (isPayloadSizeLimitError(error)) return false
      // A probe that failed says nothing yet; the next redirect asks again.
      session.siteRedirectsAway = undefined
      throw error
    }
  )
  return session.siteRedirectsAway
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

/** The configured reach of a links crawl. */
function crawlLimits(sourceConfig: Record<string, unknown>) {
  return {
    maxPages: resolveMaxPages(sourceConfig.maxPages),
    maxDepth: parseMaxDepth(sourceConfig.maxDepth) ?? WEBSITE_DEFAULT_MAX_DEPTH,
  }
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
    pace: sitePace(policy.crawlDelayMs),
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
      : `website:${page.url}`,
    metadata: {
      section: page.path.split('/').filter(Boolean)[0],
      lastModified: page.lastModified,
    },
  }
}

/**
 * Reports what a listing could not prove to the engine: a truncated one caps the listing, an
 * incomplete one makes absence from it no evidence of deletion. Either way the pages it did find
 * still sync.
 */
function reportListing(
  { listed, truncated, incomplete }: { listed: number; truncated: boolean; incomplete: boolean },
  syncContext?: Record<string, unknown>
) {
  if (truncated && syncContext) {
    syncContext.listingCapped = true
    logger.info('Website page listing capped', { listed })
  }
  if (incomplete && syncContext) {
    syncContext.reconciliationUnsafe = true
    logger.warn('Website listing is incomplete', { listed })
  }
}

/** Holds a sitemap discovery as this sync's listing, sorted by URL, and reports its gaps. */
function holdListing(
  { pages, truncated, incomplete }: WebsiteDiscovery,
  syncContext?: Record<string, unknown>
): WebsiteListing {
  reportListing({ listed: pages.length, truncated, incomplete }, syncContext)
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

type PageRead = CrawledPage<ExternalDocument>

/**
 * Reads one page: its document (with text, or recorded as withdrawn or skipped), whether it
 * belongs in a crawl's listing, and the links a crawl may follow from it. Requests keep the pace
 * the site's robots.txt asks for, and `retryOptions.signal`, when given, bounds that wait too.
 *
 * What a page itself says is permanent until the page changes, so it withdraws the page rather
 * than leaving the listing incomplete: a redirect out of the scope, a size or markup past what is
 * read, no text, or a request not to be indexed. A crawl does not reach pages linked only from
 * such a page, as it does not reach pages past its depth. A redirect out of the scope throws instead
 * when the site URL redirects away too ({@link siteRedirectsAway}); otherwise only a fetch failure
 * (network, 5xx, deadline) throws, leaving a crawl incomplete. With `identify`, a crawl's page is
 * listed under the URL a redirect finally served it from, and a page naming another in-scope page
 * as `rel="canonical"` hands the crawl that page instead of being listed; a read by external ID
 * keeps that ID.
 */
async function readPage(
  session: WebsiteSession,
  page: WebsitePage,
  {
    retryOptions,
    scope = session.scope,
    identify = false,
  }: { retryOptions?: SecureFetchRetryOptions; scope?: WebsiteScope; identify?: boolean } = {}
): Promise<PageRead> {
  const unlisted = (value: ExternalDocument): PageRead => ({ value, links: [] })
  const excluded = (reason: string, read?: { links: string[]; base: string }): PageRead => ({
    value: withdrawn(page, reason),
    withdrawn: true,
    links: read?.links ?? [],
    ...(read ? { base: read.base } : {}),
  })
  let resource: Awaited<ReturnType<typeof fetchSiteResource>>
  let finalUrl = page.url
  try {
    resource = await fetchSiteResource(
      {
        url: page.url,
        site: scope.site,
        headers: session.headers,
        accept: PAGE_ACCEPT,
        retryOptions,
        pace: session.pace,
      },
      PAGE_MAX_BYTES,
      (target) => {
        if (scopedPage(target.toString(), scope) === null) return false
        finalUrl = target.toString()
        return true
      }
    )
  } catch (error) {
    if (error instanceof RedirectOutOfScopeError) {
      if (await siteRedirectsAway(session, retryOptions)) throw error
      return excluded('The page redirects outside this source')
    }
    if (!isPayloadSizeLimitError(error)) throw error
    return excluded(sizeLimitSkipReason(PAGE_MAX_BYTES))
  }
  if (!resource) return unlisted(withdrawn(page, 'The page no longer exists on the site'))
  const contentType = resource.headers.get('content-type') ?? ''
  if (!/html/i.test(contentType)) return excluded('The URL serves a file, not an HTML page')
  const header = robotsDirectives(resource.headers.get('x-robots-tag'))
  let extracted: ReturnType<typeof extractPageText>
  try {
    extracted = extractPageText(decodePage(resource.body, contentType))
  } catch (error) {
    // Markup past the parser's limits, or nesting deep enough to exhaust the walk's stack.
    if (!isHtmlComplexityError(error) && !(error instanceof RangeError)) throw error
    return excluded('The page is too complex to read')
  }
  const { title, text, noindex, baseHref, canonicalHref } = extracted
  const links = header.nofollow ? [] : extracted.links
  let base = finalUrl
  try {
    if (baseHref) base = new URL(baseHref, finalUrl).toString()
  } catch {}
  // A page that opts out of indexing is not listed, but a crawl may still follow its links.
  if (noindex || header.noindex) return excluded('The page asks not to be indexed', { links, base })
  if (!text.trim()) return excluded('The page has no text content', { links, base })
  const identity = identify ? (scopedPage(finalUrl, scope) ?? page) : page
  const canonical = identify && canonicalHref ? scopedPage(canonicalHref, scope, base) : null
  const handOff = canonical && pageKey(canonical.url) !== pageKey(identity.url)
  const stub = pageToStub(identity)
  const document: ExternalDocument = {
    ...stub,
    title: title || stub.title,
    content: text,
    contentDeferred: false,
    contentHash: identity.lastModified
      ? stub.contentHash
      : `website:${identity.url}:${await computeContentHash(text)}`,
  }
  return {
    value: document,
    listedAs: identity,
    links,
    base,
    ...(canonical && handOff ? { canonical } : {}),
  }
}

class CrawlCursorError extends Error {
  constructor() {
    super('The website crawl cursor is unreadable; the listing restarts')
  }
}

const crawlCursorSchema = z.object({
  depth: z.number().int().min(0).max(WEBSITE_MAX_DEPTH_LIMIT),
  level: z.array(z.string()),
  next: z.array(z.string()),
  seen: z.array(z.string()),
  handedOff: z.record(z.string(), z.string()).default({}),
  listedIds: z.array(z.string()).default([]),
  admitted: z.number().int().min(0),
  listed: z.number().int().min(0),
  capped: z.boolean(),
})

/** A crawl cursor's frontier, or a {@link CrawlCursorError} that restarts the listing. */
function parseCrawlCursor(cursor: string): CrawlFrontier {
  try {
    return crawlCursorSchema.parse(JSON.parse(cursor.slice(CRAWL_CURSOR_PREFIX.length)))
  } catch {
    throw new CrawlCursorError()
  }
}

/**
 * One slice of a links crawl as a listing page. Pages come with the text the crawl read, within
 * {@link CRAWL_SLICE_TEXT_BYTES}, so the sync does not fetch them again; the cursor carries the
 * crawl's frontier to the next call, in this run or a later one.
 */
async function crawlListing(
  session: WebsiteSession,
  sourceConfig: Record<string, unknown>,
  cursor: string | undefined,
  syncContext?: Record<string, unknown>
): Promise<ExternalDocumentList> {
  const slice = await crawlSitePages(
    session.scope,
    (page, within) => readPage(session, page, { scope: within, identify: true }),
    {
      ...crawlLimits(sourceConfig),
      endsAt: Date.now() + CRAWL_SLICE_MS,
      maxDocuments: DOCS_PER_PAGE,
    },
    cursor ? parseCrawlCursor(cursor) : undefined
  )
  let nextCursor = slice.frontier && `${CRAWL_CURSOR_PREFIX}${JSON.stringify(slice.frontier)}`
  const overflow = (nextCursor?.length ?? 0) > CRAWL_CURSOR_MAX_CHARS
  if (overflow) nextCursor = undefined
  // An empty listing would reconcile every stored page away, so fail instead.
  if (!nextCursor && slice.listedTotal === 0)
    throw new Error(
      'No pages found in the site’s sitemaps or by following its links within the configured scope'
    )
  reportListing(
    {
      listed: slice.listedTotal,
      truncated: slice.truncated || overflow,
      incomplete: slice.incomplete,
    },
    syncContext
  )
  let textBytes = 0
  const listed = slice.listed.map(({ value: document }) => {
    textBytes += Buffer.byteLength(document.content)
    return textBytes <= CRAWL_SLICE_TEXT_BYTES
      ? document
      : { ...document, content: '', contentDeferred: true }
  })
  const documents = [...listed, ...slice.withdrawn]
  return { documents, nextCursor, hasMore: Boolean(nextCursor) }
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
    const mode = discoveryMode(sourceConfig.discovery)
    let listing = syncContext?.[LISTING_KEY] as WebsiteListing | undefined
    if (!listing) {
      const session = await openSession(accessToken, sourceConfig, syncContext)
      if (mode === 'links' || cursor?.startsWith(CRAWL_CURSOR_PREFIX))
        return crawlListing(session, sourceConfig, cursor, syncContext)
      const { scope, headers, pace } = session
      let discovery: WebsiteDiscovery
      try {
        discovery = await discoverSitemapPages(scope, headers, {
          configuredSitemap: configuredSitemap(sourceConfig.sitemapUrl, scope),
          limit: resolveMaxPages(sourceConfig.maxPages),
          pace,
        })
      } catch (error) {
        // A site whose sitemaps are all missing or invalid is crawled instead, as one without any.
        if (mode === 'sitemap' || !(error instanceof SitemapUnavailableError)) throw error
        /**
         * The sitemap the site declares may list pages no link reaches, so a page missing from
         * the crawl is no evidence it was deleted.
         */
        if (syncContext) syncContext.reconciliationUnsafe = true
        logger.warn('Website sitemap unavailable, crawling instead', { error: error.message })
        return crawlListing(session, sourceConfig, undefined, syncContext)
      }
      if (discovery.pages.length === 0) {
        if (mode === 'auto') return crawlListing(session, sourceConfig, undefined, syncContext)
        // An empty listing would reconcile every stored page away, so fail instead.
        throw new Error('No pages found in the site’s sitemaps within the configured scope')
      }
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
    return (await readPage(session, page)).value
  },

  isListingCursorInvalidError: (error: unknown) => error instanceof CrawlCursorError,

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
      const { scope, headers, pace } = session
      const mode = discoveryMode(sourceConfig.discovery)
      let pages: WebsitePage[] = []
      if (mode !== 'links') {
        try {
          ;({ pages } = await discoverSitemapPages(scope, headers, {
            configuredSitemap: configuredSitemap(sourceConfig.sitemapUrl, scope),
            limit: 1,
            retryOptions,
            pace,
          }))
        } catch (error) {
          if (mode === 'sitemap' || !(error instanceof SitemapUnavailableError)) throw error
        }
      }
      if (pages.length === 0 && mode !== 'sitemap') {
        // The crawl reads pages the way a sync does, within the configured limits, and stops at
        // the first page it would list.
        const crawl = await crawlSitePages(
          scope,
          (page, within) => readPage(session, page, { retryOptions, scope: within }),
          {
            ...crawlLimits(sourceConfig),
            signal: retryOptions.signal,
            maxListed: 1,
          }
        )
        // A crawl the deadline stopped before it found a page says nothing about the site.
        if (!crawl.listed.length) retryOptions.signal.throwIfAborted()
        return crawl.listed.length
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
