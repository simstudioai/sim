import { listDocumentReviewContract } from '@/lib/api/contracts/knowledge/document-review'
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

export const GET = defineInternalJsonRoute({
  contract: listDocumentReviewContract,
  auth: internalSessionAuth,
  operation: documentReviewOperations.list,
  rateLimit: internalRateLimits.none({ reason: 'Bounded read of one workspace review page' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ workspaceId: params.id }),
  useCase: listDocumentReview,
  present: ({ awaiting }) => ({ awaiting: awaiting.map(presentReviewDocument) }),
})
