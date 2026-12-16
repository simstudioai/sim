import { listOrganizationWorkspacesContract } from '@/lib/api/contracts/permission-groups'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalPermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'
import { permissionGroupOperations } from '@/lib/permission-groups/application/operations'
import { listPermissionGroupWorkspaces } from '@/lib/permission-groups/application/use-cases'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

/** A cursor resumes only the list it came from: the same organization, search and archive scope. */
function cursorScope(organizationId: string, search: string | undefined, liveOnly?: boolean) {
  return cursorScopeKey(cursorRoute(listOrganizationWorkspacesContract, { id: organizationId }), {
    search,
    liveOnly: liveOnly || undefined,
  })
}

export const GET = defineInternalJsonRoute({
  contract: listOrganizationWorkspacesContract,
  auth: internalSessionAuth,
  operation: permissionGroupOperations.listWorkspaces,
  rateLimit: internalRateLimits.none({
    reason: 'Preserve existing permission group settings behavior',
  }),
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, query }) => {
    const search = query.search || undefined
    const liveOnly = query.includeArchived === false
    return {
      organizationId: params.id,
      search,
      limit: query.limit,
      liveOnly,
      cursorKeys: readSortedCursor(
        query.cursor,
        'name',
        'asc',
        cursorScope(params.id, search, liveOnly)
      ),
    }
  },
  useCase: listPermissionGroupWorkspaces,
  present: ({ data, nextCursorKeys }, { input }) => ({
    workspaces: data,
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      'name',
      'asc',
      cursorScope(input.organizationId, input.search, input.liveOnly)
    ),
  }),
})
