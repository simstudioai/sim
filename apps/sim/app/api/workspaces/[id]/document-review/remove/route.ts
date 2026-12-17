import { removeReviewedDocumentsContract } from '@/lib/api/contracts/knowledge/document-review'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  documentReviewOperations,
  removeReviewedDocuments,
} from '@/lib/knowledge/application/document-review'

export const POST = defineInternalJsonRoute({
  contract: removeReviewedDocumentsContract,
  auth: internalSessionAuth,
  operation: documentReviewOperations.remove,
  rateLimit: internalRateLimits.user({
    bucketName: 'document-review:write',
    config: { maxTokens: 30, refillRate: 10, refillIntervalMs: 60000 },
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ workspaceId: params.id, documentIds: body.documentIds }),
  useCase: removeReviewedDocuments,
  present: ({ documentIds }) => ({ documentIds }),
})
