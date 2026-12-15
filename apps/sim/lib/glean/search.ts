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
  if (page.cursor !== undefined && page.cursor === cursor) {
    throw new GleanUnreadableError('unexpected_shape', 'search: cursor')
  }
  return page
}

/** Every result of a listing, or an error: never the part that was read before one. */
export async function searchAllOfGlean(
  mcp: GleanMcp,
  listing: GleanListing,
  sources?: readonly string[]
): Promise<GleanSearchResult[]> {
  const results: GleanSearchResult[] = []
  let cursor: string | undefined
  for (let count = 0; count < GLEAN_MAX_SEARCH_PAGES; count++) {
    const page = await searchGleanPage(mcp, listing, cursor, sources)
    results.push(...page.results)
    if (!page.hasMore) return results
    cursor = page.cursor
  }
  throw new GleanUnreadableError('unexpected_shape', 'search: more pages than expected')
}
