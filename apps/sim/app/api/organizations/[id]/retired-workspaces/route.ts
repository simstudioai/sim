import { listRetiredWorkspacesContract } from '@/lib/api/contracts/retired-workspaces'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  listRetiredWorkspaces,
  retiredWorkspaceOperations,
} from '@/lib/workspaces/member-workspaces/retired'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function cursorScope(organizationId: string) {
  return cursorScopeKey(cursorRoute(listRetiredWorkspacesContract, { id: organizationId }))
}

export const GET = defineInternalJsonRoute({
  contract: listRetiredWorkspacesContract,
  auth: internalSessionAuth,
  operation: retiredWorkspaceOperations.list,
  rateLimit: internalRateLimits.none({ reason: 'Session-only settings read for administrators.' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, query }) => ({
    organizationId: params.id,
    limit: query.limit,
    cursorKeys: readSortedCursor(query.cursor, 'retiredAt', 'asc', cursorScope(params.id)),
  }),
  useCase: listRetiredWorkspaces,
  present: ({ data, nextCursorKeys }, { input }) => ({
    workspaces: data,
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      'retiredAt',
      'asc',
      cursorScope(input.organizationId)
    ),
  }),
})
