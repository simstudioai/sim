import { z } from 'zod'
import { workspaceIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'

/** Documents one Keep, Remove or Restore may answer for. */
const MAX_DOCUMENT_REVIEW_BATCH = 100

const documentReviewParamsSchema = z.object({
  id: workspaceIdSchema,
})

const reviewDocumentSchema = z.object({
  id: z.string(),
  filename: z.string(),
  knowledgeBaseId: z.string(),
  knowledgeBaseName: z.string(),
  /** Awaiting: when it is archived without an answer. Archived: when it was archived. */
  date: z.string().nullable(),
})

export type ReviewDocumentData = z.output<typeof reviewDocumentSchema>

/** Query of a paged review list; pass `nextCursor` back as `cursor` for the page after. */
const reviewPageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(512).optional(),
})

const reviewPageSchema = z.object({
  documents: z.array(reviewDocumentSchema),
  nextCursor: z.string().nullable(),
})

/** The documents awaiting the caller's answer, oldest request first. */
export const listDocumentReviewContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/document-review',
  params: documentReviewParamsSchema,
  query: reviewPageQuerySchema,
  response: { mode: 'json', schema: reviewPageSchema },
})

/** The documents the review archived, newest first. */
export const listArchivedDocumentReviewContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/document-review/archived',
  params: documentReviewParamsSchema,
  query: reviewPageQuerySchema,
  response: { mode: 'json', schema: reviewPageSchema },
})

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
