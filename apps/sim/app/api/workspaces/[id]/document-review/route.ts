import { listDocumentReviewContract } from '@/lib/api/contracts/knowledge/document-review'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import { presentReviewDocument } from '@/lib/api/server/document-review-presenters'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  documentReviewOperations,
  listDocumentReview,
} from '@/lib/knowledge/application/document-review'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

/** A cursor resumes only the workspace list it came from. */
function cursorScope(workspaceId: string) {
  return cursorScopeKey(cursorRoute(listDocumentReviewContract, { id: workspaceId }))
}

export const GET = defineInternalJsonRoute({
  contract: listDocumentReviewContract,
  auth: internalSessionAuth,
  operation: documentReviewOperations.list,
  rateLimit: internalRateLimits.none({ reason: 'Bounded page of one workspace review list' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, query }) => ({
    workspaceId: params.id,
    limit: query.limit,
    cursorKeys: readSortedCursor(query.cursor, 'requestedAt', 'asc', cursorScope(params.id)),
  }),
  useCase: listDocumentReview,
  present: ({ data, nextCursorKeys }, { input }) => ({
    documents: data.map(presentReviewDocument),
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      'requestedAt',
      'asc',
      cursorScope(input.workspaceId)
    ),
  }),
})
