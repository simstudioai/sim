import { dbReplica } from '@sim/db'
import { organizationSearchRequest } from '@sim/db/schema'
import { and, desc, eq, gte, lt, sql } from 'drizzle-orm'
import type { SearchRequestGrouping } from '@/lib/billing/search-requests/types'

const GROUP_COLUMNS = {
  member: organizationSearchRequest.userId,
  type: organizationSearchRequest.requestType,
  surface: organizationSearchRequest.surface,
  outcome: organizationSearchRequest.outcome,
} as const satisfies Record<SearchRequestGrouping, unknown>

const succeeded = sql`${organizationSearchRequest.outcome} = 'success'`

export interface SearchRequestGroup {
  /** The group's value; null for requests no person could be identified for. */
  key: string | null
  requests: number
  succeeded: number
  /** Answers still being written. */
  pending: number
  /** Dollars their model runs cost, as charged in credits. */
  cost: string
}

/**
 * An organization's Search requests that began in a window, in groups, the largest first. Reads one
 * group past `limit`, so a caller can tell a complete list from a cut one.
 */
export async function readSearchRequestGroups({
  organizationId,
  start,
  end,
  groupBy,
  limit,
}: {
  organizationId: string
  start: Date
  end: Date
  groupBy: SearchRequestGrouping
  limit: number
}): Promise<SearchRequestGroup[]> {
  const key = GROUP_COLUMNS[groupBy]
  const requests = sql<number>`count(*)::int`
  return dbReplica
    .select({
      key: sql<string | null>`${key}`,
      requests,
      succeeded: sql<number>`(count(*) FILTER (WHERE ${succeeded}))::int`,
      pending: sql<number>`(count(*) FILTER (WHERE ${organizationSearchRequest.outcome} = 'pending'))::int`,
      cost: sql<string>`coalesce(sum(${organizationSearchRequest.cost}), 0)::text`,
    })
    .from(organizationSearchRequest)
    .where(
      and(
        eq(organizationSearchRequest.organizationId, organizationId),
        gte(organizationSearchRequest.createdAt, start),
        lt(organizationSearchRequest.createdAt, end)
      )
    )
    .groupBy(key)
    .orderBy(desc(requests), sql`${key} NULLS LAST`)
    .limit(limit + 1)
}
