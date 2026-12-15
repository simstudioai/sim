import { createGleanTransientError, GleanUnreadableError } from '@/lib/glean/errors'
import type { GleanMcp } from '@/lib/glean/mcp'
import {
  type GleanSearchPage,
  type GleanSearchResult,
  parseGleanSearchResults,
} from '@/lib/glean/search-results'

const PAGE_SIZE = 100
/** Far past any person's library; only a listing that never ends reaches it. */
export const GLEAN_MAX_SEARCH_PAGES = 1_000
/** Room for the clocks of Sim and Glean to differ. */
export const GLEAN_CLOCK_SLACK_MS = 5 * 60 * 1000

export function tooManyGleanPages(): GleanUnreadableError {
  return new GleanUnreadableError('unexpected_shape', 'search: more pages than expected')
}

export interface GleanListing {
  /** Omitted only where Glean's own filter already names the source. */
  app?: 'artifacts'
  owner?: 'me'
  filter?: string
  /** `YYYY-MM-DD`; Glean lists what was updated after that day. */
  after?: string
}

/**
 * One page of everything a filter matches, newest first. Glean wants the same filters with every
 * cursor, so a listing is fixed for all of its pages.
 *
 * @param sources The sources whose failure means items are missing from this listing. Every source
 * counts when omitted.
 */
export async function searchGleanPage(
  mcp: GleanMcp,
  listing: GleanListing,
  cursor: string | undefined,
  sources?: readonly string[]
): Promise<GleanSearchPage> {
  const answer = await mcp.call('search', {
    query: '*',
    sort_by_recency: true,
    num_results: PAGE_SIZE,
    ...(listing.app ? { app: listing.app } : {}),
    ...(listing.owner ? { owner: listing.owner } : {}),
    ...(listing.filter ? { dynamic_search_result_filters: listing.filter } : {}),
    ...(listing.after ? { after: listing.after } : {}),
    ...(cursor ? { cursor } : {}),
  })
  const page = parseGleanSearchResults(answer.text)
  if (page.failedSources.some((source) => !sources || sources.includes(source))) {
    throw createGleanTransientError('provider_unavailable')
  }
  // Glean said there was more. Without it the cursor no longer works, and this is not the end.
  if (cursor && page.results.length === 0) throw createGleanTransientError('provider_unavailable')
  if (page.cursor !== undefined && page.cursor === cursor) {
    throw new GleanUnreadableError('unexpected_shape', 'search: cursor')
  }
  return page
}

async function* searchGleanPages(
  mcp: GleanMcp,
  listing: GleanListing,
  sources?: readonly string[]
): AsyncGenerator<GleanSearchPage> {
  let cursor: string | undefined
  for (let count = 0; count < GLEAN_MAX_SEARCH_PAGES; count++) {
    const page = await searchGleanPage(mcp, listing, cursor, sources)
    yield page
    if (!page.cursor) return
    cursor = page.cursor
  }
  throw tooManyGleanPages()
}

/**
 * What changed while a listing was being paged. A change moves an item to the top, past the pages
 * already read, so a listing that did not look there again could end without it.
 */
export async function searchGleanChangedSince(
  mcp: GleanMcp,
  listing: GleanListing,
  startedAt: number,
  sources?: readonly string[]
): Promise<GleanSearchResult[]> {
  const isChange = ({ updatedAt }: GleanSearchResult) =>
    updatedAt.getTime() >= startedAt - GLEAN_CLOCK_SLACK_MS
  const changed: GleanSearchResult[] = []
  for await (const { results } of searchGleanPages(mcp, listing, sources)) {
    changed.push(...results.filter(isChange))
    if (!results.every(isChange)) break
  }
  return changed
}

/** One entry per link, the latest version of each. */
export function latestOfEach(results: GleanSearchResult[]): GleanSearchResult[] {
  const byLink = new Map<string, GleanSearchResult>()
  for (const result of results) {
    const known = byLink.get(result.link)
    if (!known || known.updatedAt <= result.updatedAt) byLink.set(result.link, result)
  }
  return [...byLink.values()]
}

/** Every result of a listing, or an error: never the part that was read before one. */
export async function searchAllOfGlean(
  mcp: GleanMcp,
  listing: GleanListing,
  sources?: readonly string[]
): Promise<GleanSearchResult[]> {
  const startedAt = Date.now()
  const pages: GleanSearchResult[][] = []
  for await (const { results } of searchGleanPages(mcp, listing, sources)) pages.push(results)
  if (pages.length === 1) return pages[0]
  const changed = await searchGleanChangedSince(mcp, listing, startedAt, sources)
  return latestOfEach([...pages.flat(), ...changed])
}
