import { mapSettledWithConcurrency } from '@sim/utils/concurrency'
import {
  scopedPage,
  type WebsiteDiscovery,
  type WebsitePage,
  type WebsiteScope,
} from '@/connectors/website/sitemap'

/** Pages read at once while crawling, bounding the load a sync puts on one site. */
const CRAWL_CONCURRENCY = 4

/**
 * What reading one page told the crawl: whether the page belongs in the listing (with the hash of
 * its text, the listing's change indicator), and the links it offers. A page the site no longer
 * serves, or that is not an HTML page, is not listed.
 */
export interface CrawledPage {
  listed: boolean
  contentHash?: string
  links: string[]
  /** Where the page's relative links resolve: its final URL after redirects, or its `<base>`. */
  base?: string
  /** The page exists but could not be read, so the links it holds are unknown. */
  unreadable?: boolean
}

interface CrawlLimits {
  maxPages: number
  maxDepth: number
  /**
   * Ends the crawl: reads in flight are cancelled and none start after it, and what the crawl found
   * by then is a truncated listing.
   */
  signal: AbortSignal
  /** Stops the crawl once this many pages are listed, when only some are needed. */
  maxListed?: number
}

/**
 * Discovers a site's pages by following links breadth-first from the configured URL: each
 * in-scope page is read once, never deeper than `maxDepth` links from the start, and no more pages
 * are queued than `maxPages`. A crawl cut by the page cap or its signal is truncated, and one
 * where a page could not be read is incomplete, so neither lets an unlisted page read as removed.
 * A configured URL outside the include paths is still read for its links, but not listed: `read`
 * receives the scope a page and its redirects must stay within.
 */
export async function crawlSitePages(
  scope: WebsiteScope,
  read: (page: WebsitePage, signal: AbortSignal, within: WebsiteScope) => Promise<CrawledPage>,
  limits: CrawlLimits
): Promise<WebsiteDiscovery> {
  // Relative links resolve against the URL a page is finally served at, as a browser's would.
  const seed = (within: WebsiteScope) =>
    scopedPage(scope.site.baseUrl, within) ?? scopedPage(`${scope.site.baseUrl}/`, within)
  const listedStart = seed(scope)
  const startScope = listedStart ? scope : { ...scope, include: [] }
  const start = listedStart ?? seed(startScope)
  if (!start)
    throw new Error(
      'The website URL is excluded by the configured paths or disallowed by robots.txt'
    )
  const pages: WebsitePage[] = []
  const seen = new Set([start.url])
  let level = [start]
  let truncated = false
  let incomplete = false
  for (let depth = 0; level.length; depth++) {
    const next: WebsitePage[] = []
    for (let offset = 0; offset < level.length; offset += CRAWL_CONCURRENCY) {
      if (limits.signal.aborted) return { pages, truncated: true, incomplete }
      const batch = level.slice(offset, offset + CRAWL_CONCURRENCY)
      const results = await mapSettledWithConcurrency(batch, CRAWL_CONCURRENCY, (page) =>
        read(page, limits.signal, depth === 0 ? startScope : scope)
      )
      for (const [index, result] of results.entries()) {
        const page = batch[index]
        if (!page) continue
        if (result.status === 'rejected' || result.value.unreadable) {
          incomplete = true
          continue
        }
        if (result.value.listed && (depth > 0 || listedStart))
          pages.push({ ...page, contentHash: result.value.contentHash })
        if (limits.maxListed && pages.length >= limits.maxListed)
          return { pages, truncated: true, incomplete }
        if (depth >= limits.maxDepth) continue
        const before = seen.size
        for (const link of result.value.links) {
          const found = scopedPage(link, scope, result.value.base ?? page.url)
          if (!found || seen.has(found.url)) continue
          if (seen.size >= limits.maxPages) {
            truncated = true
            break
          }
          seen.add(found.url)
          next.push(found)
        }
        // A start page that leads nowhere is more likely unread (a client-rendered site) than a
        // site of one page, so it does not prove the site's other pages are gone.
        if (depth === 0 && seen.size === before && !truncated) incomplete = true
      }
    }
    level = next
  }
  return { pages, truncated, incomplete }
}
