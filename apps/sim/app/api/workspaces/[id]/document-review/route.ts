import { listDocumentReviewContract } from '@/lib/api/contracts/knowledge/document-review'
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
  present: ({ awaiting, archived }) => {
    const toWire = (doc: (typeof awaiting)[number] | (typeof archived)[number]) => ({
      id: doc.id,
      filename: doc.filename,
      knowledgeBaseId: doc.knowledgeBaseId,
      knowledgeBaseName: doc.knowledgeBaseName,
      uploadedAt: doc.uploadedAt.toISOString(),
      archivesAt: doc.archivesAt?.toISOString() ?? null,
      archivedAt: doc.archivedAt?.toISOString() ?? null,
    })
    return { awaiting: awaiting.map(toWire), archived: archived.map(toWire) }
  },
})
