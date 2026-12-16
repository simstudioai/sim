import { z } from 'zod'
import { createGleanTransientError, GleanUnreadableError } from '@/lib/glean/errors'
import type { GleanMcp } from '@/lib/glean/mcp'
import {
  type GleanSearchPage,
  type GleanSearchResult,
  parseGleanSearchResults,
} from '@/lib/glean/search-results'

const PAGE_SIZE = 100
/** Far past any person's library; only a listing that never ends reaches it. */
const MAX_SEARCH_PAGES = 1_000
/** Room for the clocks of Sim and Glean to differ. */
export const GLEAN_CLOCK_SLACK_MS = 5 * 60 * 1000

export interface GleanListing {
  /** Omitted only where Glean's own filter already names the source. */
  app?: 'artifacts' | 'assistant'
  owner?: 'me'
  filter?: string
  /** `YYYY-MM-DD`; Glean lists what was updated after that day. */
  after?: string
  /** The sources whose failure means items are missing from this listing; every one if omitted. */
  sources?: readonly string[]
}

/** Where a listing goes on. It can be kept and picked up later, by another worker too. */
export const gleanListingPositionSchema = z.object({
  /** When the listing's first page was read. */
  startedAt: z.number(),
  page: z.number(),
  cursor: z.string(),
})

export type GleanListingPosition = z.infer<typeof gleanListingPositionSchema>

/**
 * One page of everything a filter matches, newest first. Glean wants the same filters with every
 * cursor, so a listing is fixed for all of its pages.
 */
async function searchGleanPage(
  mcp: GleanMcp,
  listing: GleanListing,
  cursor: string | undefined
): Promise<GleanSearchPage> {
  const { app, owner, filter, after, sources } = listing
  const answer = await mcp.call('search', {
    query: '*',
    sort_by_recency: true,
    num_results: PAGE_SIZE,
    app,
    owner,
    dynamic_search_result_filters: filter,
    after,
    cursor,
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

function tooManyPages(): GleanUnreadableError {
  return new GleanUnreadableError('unexpected_shape', 'search: more pages than expected')
}

/**
 * What changed while a listing was being paged. A change moves an item to the top, past the pages
 * already read, so a listing that did not look there again could end without it.
 */
async function searchGleanChangedSince(
  mcp: GleanMcp,
  listing: GleanListing,
  startedAt: number
): Promise<GleanSearchResult[]> {
  const isChange = ({ updatedAt }: GleanSearchResult) =>
    updatedAt.getTime() >= startedAt - GLEAN_CLOCK_SLACK_MS
  const changed: GleanSearchResult[] = []
  let cursor: string | undefined
  for (let count = 0; count < MAX_SEARCH_PAGES; count++) {
    const page = await searchGleanPage(mcp, listing, cursor)
    changed.push(...page.results.filter(isChange))
    if (!page.cursor || !page.results.every(isChange)) return changed
    cursor = page.cursor
  }
  throw tooManyPages()
}

/** One entry per link, the latest version of each. */
function latestOfEach(results: GleanSearchResult[]): GleanSearchResult[] {
  const byLink = new Map<string, GleanSearchResult>()
  for (const result of results) {
    const known = byLink.get(result.link)
    if (!known || known.updatedAt <= result.updatedAt) byLink.set(result.link, result)
  }
  return [...byLink.values()]
}

/**
 * Reads a listing one page at a time, from the start or from `position`. No `next` means everything
 * was listed, what changed along the way included.
 */
export async function searchGleanStep(
  mcp: GleanMcp,
  listing: GleanListing,
  position?: GleanListingPosition
): Promise<{ results: GleanSearchResult[]; next?: GleanListingPosition }> {
  const { startedAt, page, cursor } = position ?? {
    startedAt: Date.now(),
    page: 1,
    cursor: undefined,
  }
  if (page > MAX_SEARCH_PAGES) throw tooManyPages()
  const found = await searchGleanPage(mcp, listing, cursor)
  const changed =
    found.cursor || page === 1 ? [] : await searchGleanChangedSince(mcp, listing, startedAt)
  return {
    results: latestOfEach([...found.results, ...changed]),
    next: found.cursor ? { startedAt, page: page + 1, cursor: found.cursor } : undefined,
  }
}

/** Every result of a listing, or an error: never the part that was read before one. */
export async function searchAllOfGlean(
  mcp: GleanMcp,
  listing: GleanListing
): Promise<GleanSearchResult[]> {
  const results: GleanSearchResult[] = []
  let position: GleanListingPosition | undefined
  do {
    const step = await searchGleanStep(mcp, listing, position)
    results.push(...step.results)
    position = step.next
  } while (position)
  return latestOfEach(results)
}
