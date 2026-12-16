import { restoreReviewedDocumentsContract } from '@/lib/api/contracts/knowledge/document-review'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  documentReviewOperations,
  restoreReviewedDocuments,
} from '@/lib/knowledge/application/document-review'

export const POST = defineInternalJsonRoute({
  contract: restoreReviewedDocumentsContract,
  auth: internalSessionAuth,
  operation: documentReviewOperations.restore,
  rateLimit: internalRateLimits.user({
    bucketName: 'document-review:write',
    config: { maxTokens: 30, refillRate: 10, refillIntervalMs: 60000 },
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ workspaceId: params.id, documentIds: body.documentIds }),
  useCase: restoreReviewedDocuments,
  present: ({ documentIds }) => ({ documentIds }),
})
