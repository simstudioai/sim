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

/** A cursor resumes only the list it came from: the same organization, search, archive scope and ids. */
function cursorScope(input: {
  organizationId: string
  search?: string
  liveOnly?: boolean
  ids?: string[]
}) {
  return cursorScopeKey(
    cursorRoute(listOrganizationWorkspacesContract, { id: input.organizationId }),
    { search: input.search, liveOnly: input.liveOnly || undefined, ids: input.ids }
  )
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
    const scope = {
      organizationId: params.id,
      search: query.search || undefined,
      liveOnly: query.includeArchived === false,
      ids: query.ids,
    }
    return {
      ...scope,
      limit: query.limit,
      cursorKeys: readSortedCursor(query.cursor, 'name', 'asc', cursorScope(scope)),
    }
  },
  useCase: listPermissionGroupWorkspaces,
  present: ({ data, nextCursorKeys }, { input }) => ({
    workspaces: data,
    nextCursor: writeSortedCursor(nextCursorKeys, 'name', 'asc', cursorScope(input)),
  }),
})
