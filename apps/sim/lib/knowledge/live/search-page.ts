import { resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { organizationSearchRequest, workspace } from '@sim/db/schema'
import { hmacSha256Hex } from '@sim/security/hmac'
import { and, eq, gte } from 'drizzle-orm'
import { appSearchSurface, trackSearchRequest } from '@/lib/billing/search-requests/track'
import type { OperationUseCase } from '@/lib/core/application'
import { env } from '@/lib/core/config/env'
import {
  type LiveKnowledgeSearchData,
  type LiveSearchInput,
  searchLiveKnowledge,
} from '@/lib/knowledge/live/application'

/** The page loads its results again when it is revisited; within this window that is one search. */
const REPEAT_WINDOW_MS = 60_000

type SearchPageInput = LiveSearchInput & {
  /** The results of a search saved in a chat, loaded again rather than asked for. */
  reopened?: boolean
}

/** The page derives a relative date range from when it loaded, so its dates count by day. */
function searchedFilters(filters: LiveSearchInput['filters']) {
  if (!filters) return undefined
  const { startDate, endDate, modifiedAfter, modifiedBefore, ...rest } = filters
  return [rest, [startDate, endDate, modifiedAfter, modifiedBefore].map((at) => at?.slice(0, 10))]
}

/** One ID for a search and its repeats within the window, from a keyed hash that hides the query. */
async function searchIdentity(search: unknown): Promise<string> {
  const now = Date.now()
  const minute = Math.floor(now / REPEAT_WINDOW_MS)
  const idAt = (window: number) =>
    hmacSha256Hex(`search-page:${window}:${JSON.stringify(search)}`, env.BETTER_AUTH_SECRET)
  const [previous] = await db
    .select({ id: organizationSearchRequest.id })
    .from(organizationSearchRequest)
    .where(
      and(
        eq(organizationSearchRequest.id, idAt(minute - 1)),
        gte(organizationSearchRequest.createdAt, new Date(now - REPEAT_WINDOW_MS))
      )
    )
    .limit(1)
  return previous?.id ?? idAt(minute)
}

async function searchedOrganization(input: LiveSearchInput): Promise<string | null> {
  if (input.organizationId) return input.organizationId
  if (!input.workspaceId) return null
  const [row] = await db
    .select({ organizationId: workspace.organizationId })
    .from(workspace)
    .where(eq(workspace.id, input.workspaceId))
    .limit(1)
  return row?.organizationId ?? null
}

/** A search from the Search page: a live search, recorded as one of its organization's requests. */
export const searchFromSearchPage: OperationUseCase<
  typeof searchLiveKnowledge.operation,
  SearchPageInput,
  LiveKnowledgeSearchData
> = {
  operation: searchLiveKnowledge.operation,
  async execute({ input: { reopened, ...input }, ...call }) {
    const run = () => searchLiveKnowledge.execute({ ...call, input })
    const organizationId = reopened ? null : await searchedOrganization(input)
    if (!organizationId) return run()
    const id = await searchIdentity([
      resolvePrincipalSubjectUserId(call.principal),
      input.organizationId ?? input.workspaceId,
      input.query,
      input.topK,
      searchedFilters(input.filters),
      input.nativeQueries,
    ])
    return trackSearchRequest(
      {
        id,
        principal: call.principal,
        organizationId,
        type: 'search',
        surface: appSearchSurface(),
        signal: input.signal,
      },
      run
    )
  },
}
