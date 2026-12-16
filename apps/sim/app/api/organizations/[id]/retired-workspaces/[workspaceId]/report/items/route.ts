import { listRetiredWorkspaceItemsContract } from '@/lib/api/contracts/retired-workspaces'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalOrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { retiredWorkspaceOperations } from '@/lib/workspaces/member-workspaces/operations'
import { listRetiredWorkspaceReportItems } from '@/lib/workspaces/member-workspaces/report'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** A cursor resumes only the list it came from: the same workspace and kind. */
function cursorScope(organizationId: string, workspaceId: string, kind: string) {
  return cursorScopeKey(
    cursorRoute(listRetiredWorkspaceItemsContract, { id: organizationId, workspaceId }),
    { kind }
  )
}

export const GET = defineInternalJsonRoute({
  contract: listRetiredWorkspaceItemsContract,
  auth: internalSessionAuth,
  operation: retiredWorkspaceOperations.readReport,
  rateLimit: internalRateLimits.none({ reason: 'Session-only settings read for administrators.' }),
  errorPolicy: internalOrganizationErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ params, query }) => ({
    organizationId: params.id,
    workspaceId: params.workspaceId,
    kind: query.kind,
    sortOrder: 'asc' as const,
    limit: query.limit,
    cursorKeys: readSortedCursor(
      query.cursor,
      'name',
      'asc',
      cursorScope(params.id, params.workspaceId, query.kind)
    ),
  }),
  useCase: listRetiredWorkspaceReportItems,
  present: ({ data, nextCursorKeys }, { input }) => ({
    items: data,
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      'name',
      'asc',
      cursorScope(input.organizationId, input.workspaceId, input.kind)
    ),
  }),
})
