import {
  listOrganizationWorkspaceDirectoryContract,
  type OrganizationWorkspaceGroup,
} from '@/lib/api/contracts/organization-workspaces'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalOrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { organizationOperations } from '@/lib/organizations/application/operations'
import { listOrganizationWorkspaces } from '@/lib/organizations/application/reads'
import type { OrganizationWorkspaceFilters } from '@/lib/organizations/queries'
import { retiredWorkspaceDeletesAt } from '@/lib/workspaces/retirement/state'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** Each group as filters on the organization's workspaces, and the order it is listed in. */
const GROUP_QUERIES = {
  team: { filters: { kind: ['team', 'managed'] }, sortBy: 'name', sortOrder: 'asc' },
  member: { filters: { kind: 'member', status: 'active' }, sortBy: 'name', sortOrder: 'asc' },
  retired: { filters: { status: 'retired' }, sortBy: 'retiredAt', sortOrder: 'asc' },
  deleted: { filters: { status: 'deleted' }, sortBy: 'archivedAt', sortOrder: 'desc' },
  inactive: { filters: { activity: 'inactive' }, sortBy: 'name', sortOrder: 'asc' },
} as const satisfies Record<
  OrganizationWorkspaceGroup,
  {
    filters: OrganizationWorkspaceFilters
    sortBy: 'name' | 'retiredAt' | 'archivedAt'
    sortOrder: 'asc' | 'desc'
  }
>

/**
 * A cursor resumes only the list it came from: the same organization, filters, search and member.
 * Every group has its own filters, so a cursor never crosses groups.
 */
function cursorScope(
  organizationId: string,
  filters: OrganizationWorkspaceFilters & { search?: string }
) {
  return cursorScopeKey(
    cursorRoute(listOrganizationWorkspaceDirectoryContract, { id: organizationId }),
    {
      kind: filters.kind,
      status: filters.status,
      activity: filters.activity,
      search: filters.search,
      memberUserId: filters.memberUserId,
    }
  )
}

export const GET = defineInternalJsonRoute({
  contract: listOrganizationWorkspaceDirectoryContract,
  auth: internalSessionAuth,
  operation: organizationOperations.listWorkspaces,
  rateLimit: internalRateLimits.none({ reason: 'Session-only settings read for administrators.' }),
  errorPolicy: internalOrganizationErrorPolicy,
  mapInput: ({ params, query }) => {
    const { filters, sortBy, sortOrder } = GROUP_QUERIES[query.group]
    const scope = {
      ...filters,
      search: query.search || undefined,
      memberUserId: query.memberUserId,
    }
    return {
      organizationId: params.id,
      ...scope,
      sortBy,
      sortOrder,
      limit: query.limit,
      cursorKeys: readSortedCursor(query.cursor, sortBy, sortOrder, cursorScope(params.id, scope)),
    }
  },
  useCase: listOrganizationWorkspaces,
  present: ({ data, nextCursorKeys }, { input }) => ({
    workspaces: data.map(({ activity, archivedAt, ...workspace }) => ({
      ...workspace,
      retiredAt: workspace.retiredAt?.toISOString() ?? null,
      deletesAt: workspace.retiredAt
        ? retiredWorkspaceDeletesAt(workspace.retiredAt).toISOString()
        : null,
      deletedAt: archivedAt?.toISOString() ?? null,
      activity: activity && {
        ...activity,
        lastVisitAt: activity.lastVisitAt?.toISOString() ?? null,
        lastRunAt: activity.lastRunAt?.toISOString() ?? null,
      },
    })),
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      input.sortBy,
      input.sortOrder,
      cursorScope(input.organizationId, input)
    ),
  }),
})
