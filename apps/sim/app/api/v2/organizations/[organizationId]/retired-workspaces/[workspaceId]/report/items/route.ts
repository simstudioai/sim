import { v2ListRetiredWorkspaceItemsContract } from '@/lib/api/contracts/v2/retired-workspaces'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { retiredWorkspaceOperations } from '@/lib/workspaces/member-workspaces/operations'
import { listRetiredWorkspaceReportItems } from '@/lib/workspaces/member-workspaces/report'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

/** A cursor resumes only the list it came from: the same workspace and kind. */
function cursorScope(params: { organizationId: string; workspaceId: string }, kind: string) {
  return cursorScopeKey(cursorRoute(v2ListRetiredWorkspaceItemsContract, params), { kind })
}

export const GET = defineV2JsonRoute({
  contract: v2ListRetiredWorkspaceItemsContract,
  operation: retiredWorkspaceOperations.readReport,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, query }) => ({
    ...params,
    kind: query.kind,
    sortOrder: query.sortOrder,
    limit: query.limit,
    cursorKeys: readSortedCursor(
      query.cursor,
      query.sortBy,
      query.sortOrder,
      cursorScope(params, query.kind)
    ),
  }),
  useCase: listRetiredWorkspaceReportItems,
  present: ({ data, nextCursorKeys }, { params, query }) => ({
    data,
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      query.sortBy,
      query.sortOrder,
      cursorScope(params, query.kind)
    ),
  }),
})
