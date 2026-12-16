import { z } from 'zod'
import { workspaceIdSchema } from '@/lib/api/contracts/primitives'
import { type ContractJsonResponse, defineRouteContract } from '@/lib/api/contracts/types'

/** Documents one Keep, Remove or Restore may answer for. */
export const MAX_DOCUMENT_REVIEW_BATCH = 100

const documentReviewParamsSchema = z.object({
  id: workspaceIdSchema,
})

const reviewDocumentSchema = z.object({
  id: z.string(),
  filename: z.string(),
  knowledgeBaseId: z.string(),
  knowledgeBaseName: z.string(),
  uploadedAt: z.string(),
  /** Awaiting documents: when it is archived without an answer. */
  archivesAt: z.string().nullable(),
  /** Archived documents: when the review archived it. */
  archivedAt: z.string().nullable(),
})

export type ReviewDocumentData = z.output<typeof reviewDocumentSchema>

export const listDocumentReviewContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/document-review',
  params: documentReviewParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      awaiting: z.array(reviewDocumentSchema),
      archived: z.array(reviewDocumentSchema),
    }),
  },
})

export type DocumentReviewList = ContractJsonResponse<typeof listDocumentReviewContract>

const documentReviewBodySchema = z.object({
  documentIds: z
    .array(z.string().min(1))
    .min(1, 'Choose at least one document')
    .max(MAX_DOCUMENT_REVIEW_BATCH, `Choose at most ${MAX_DOCUMENT_REVIEW_BATCH} documents`),
})

const documentReviewResultSchema = z.object({
  /** The documents answered for; any other id was not awaiting this answer or not the caller's. */
  documentIds: z.array(z.string()),
})

export const keepReviewedDocumentsContract = defineRouteContract({
  method: 'POST',
  path: '/api/workspaces/[id]/document-review/keep',
  params: documentReviewParamsSchema,
  body: documentReviewBodySchema,
  response: { mode: 'json', schema: documentReviewResultSchema },
})

export const removeReviewedDocumentsContract = defineRouteContract({
  method: 'POST',
  path: '/api/workspaces/[id]/document-review/remove',
  params: documentReviewParamsSchema,
  body: documentReviewBodySchema,
  response: { mode: 'json', schema: documentReviewResultSchema },
})

export const restoreReviewedDocumentsContract = defineRouteContract({
  method: 'POST',
  path: '/api/workspaces/[id]/document-review/restore',
  params: documentReviewParamsSchema,
  body: documentReviewBodySchema,
  response: { mode: 'json', schema: documentReviewResultSchema },
})
