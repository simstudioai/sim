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
import { retiredWorkspaceDeletesAt } from '@/lib/workspaces/member-workspaces/retired'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** Each group as filters on the organization's workspaces, and the order it is listed in. */
const GROUP_QUERIES = {
  team: { filters: { kind: ['team', 'managed'] }, sortBy: 'name' },
  member: { filters: { kind: 'member', status: 'active' }, sortBy: 'name' },
  retired: { filters: { status: 'retired' }, sortBy: 'retiredAt' },
} as const satisfies Record<OrganizationWorkspaceGroup, { sortBy: 'name' | 'retiredAt' }>

/** A cursor resumes only the list it came from: the same organization, group, search and member. */
function cursorScope(
  organizationId: string,
  query: { group: OrganizationWorkspaceGroup; search?: string; memberUserId?: string }
) {
  return cursorScopeKey(
    cursorRoute(listOrganizationWorkspaceDirectoryContract, { id: organizationId }),
    { group: query.group, search: query.search, memberUserId: query.memberUserId }
  )
}

export const GET = defineInternalJsonRoute({
  contract: listOrganizationWorkspaceDirectoryContract,
  auth: internalSessionAuth,
  operation: organizationOperations.listWorkspaces,
  rateLimit: internalRateLimits.none({ reason: 'Session-only settings read for administrators.' }),
  errorPolicy: internalOrganizationErrorPolicy,
  mapInput: ({ params, query }) => {
    const { filters, sortBy } = GROUP_QUERIES[query.group]
    const scope = {
      group: query.group,
      search: query.search || undefined,
      memberUserId: query.memberUserId,
    }
    return {
      organizationId: params.id,
      ...filters,
      ...scope,
      sortBy,
      sortOrder: 'asc' as const,
      limit: query.limit,
      cursorKeys: readSortedCursor(query.cursor, sortBy, 'asc', cursorScope(params.id, scope)),
    }
  },
  useCase: listOrganizationWorkspaces,
  present: ({ data, nextCursorKeys }, { input }) => ({
    workspaces: data.map((workspace) => ({
      ...workspace,
      retiredAt: workspace.retiredAt?.toISOString() ?? null,
      deletesAt: workspace.retiredAt
        ? retiredWorkspaceDeletesAt(workspace.retiredAt).toISOString()
        : null,
    })),
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      input.sortBy,
      'asc',
      cursorScope(input.organizationId, input)
    ),
  }),
})
