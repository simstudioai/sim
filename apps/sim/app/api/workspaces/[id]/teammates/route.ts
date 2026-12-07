import { listWorkspaceTeammatesContract } from '@/lib/api/contracts/workspaces'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import {
  defineInternalJsonRoute,
  internalErrorResponse,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  extendInternalErrorPolicy,
  InternalUnauthenticatedError,
} from '@/lib/api/server/routes/internal-json-route'
import {
  InsufficientWorkspacePermissionsError,
  NoWorkspaceAccessError,
} from '@/lib/core/application/workspace-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { listWorkspaceTeammates } from '@/lib/workspaces/application/manage-permissions'
import { workspacePermissionOperations } from '@/lib/workspaces/application/operations'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

/** A cursor resumes only the list it came from: the same workspace and search. */
function cursorScope(id: string, search: string | undefined) {
  return cursorScopeKey(cursorRoute(listWorkspaceTeammatesContract, { id }), { search })
}

/** A workspace the caller cannot read answers as one that does not exist, as the roster read does. */
const teammatesErrorPolicy = extendInternalErrorPolicy(
  internalOrchestrationErrorPolicy,
  (error) => {
    if (error instanceof InternalUnauthenticatedError)
      return internalErrorResponse(401, { error: 'Authentication required' })
    if (
      error instanceof InsufficientWorkspacePermissionsError ||
      error instanceof NoWorkspaceAccessError ||
      (error instanceof OrchestrationError && error.code === 'not_found')
    )
      return internalErrorResponse(404, { error: 'Workspace not found or access denied' })
    return null
  }
)

export const GET = defineInternalJsonRoute({
  contract: listWorkspaceTeammatesContract,
  auth: internalSessionAuth,
  operation: workspacePermissionOperations.read,
  // A list read a page per scroll and once per settled search keystroke, as the access requests are.
  rateLimit: internalRateLimits.user({
    bucketName: 'workspace-teammates',
    config: { maxTokens: 120, refillRate: 60, refillIntervalMs: 60_000 },
  }),
  errorPolicy: teammatesErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ params, query }) => {
    const search = query.search || undefined
    return {
      workspaceId: params.id,
      search,
      cursorKeys: readSortedCursor(query.cursor, 'name', 'asc', cursorScope(params.id, search)),
    }
  },
  useCase: listWorkspaceTeammates,
  present: ({ data, nextCursorKeys }, { input }) => ({
    teammates: data,
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      'name',
      'asc',
      cursorScope(input.workspaceId, input.search)
    ),
  }),
})
