import { type Principal, resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { organizationSearchRequest, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { hmacSha256Hex } from '@sim/security/hmac'
import { getErrorMessage } from '@sim/utils/errors'
import { and, eq, gte } from 'drizzle-orm'
import { appSearchSurface, trackSearchRequest } from '@/lib/billing/search-requests/track'
import type { OperationUseCase } from '@/lib/core/application'
import { env } from '@/lib/core/config/env'
import {
  type LiveKnowledgeSearchData,
  type LiveSearchInput,
  searchLiveKnowledge,
} from '@/lib/knowledge/live/application'

const logger = createLogger('SearchPage')

/** The page loads its results again when it is revisited; within this window that is one search. */
const REPEAT_WINDOW_MS = 60_000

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

/**
 * How a page search is recorded, or undefined when it belongs to no organization. A lookup that
 * fails leaves the search unrecorded rather than refused.
 */
async function searchRecord(principal: Principal, input: LiveSearchInput) {
  try {
    const organizationId = await searchedOrganization(input)
    if (!organizationId) return undefined
    const surface = appSearchSurface()
    const id = await searchIdentity([
      resolvePrincipalSubjectUserId(principal),
      surface,
      input.organizationId ?? input.workspaceId,
      input.query,
      input.topK,
      searchedFilters(input.filters),
      input.nativeQueries,
    ])
    return { id, principal, organizationId, type: 'search', surface, signal: input.signal } as const
  } catch (error) {
    logger.error('Page search will not be recorded', { error: getErrorMessage(error) })
    return undefined
  }
}

/** A search from the Search page: a live search, recorded as one of its organization's requests. */
export const searchFromSearchPage: OperationUseCase<
  typeof searchLiveKnowledge.operation,
  LiveSearchInput,
  LiveKnowledgeSearchData
> = {
  operation: searchLiveKnowledge.operation,
  async execute(call) {
    const record = await searchRecord(call.principal, call.input)
    const run = () => searchLiveKnowledge.execute(call)
    return record ? trackSearchRequest(record, run) : run()
  },
}
