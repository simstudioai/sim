import { AuditAction, AuditResourceType } from '@sim/audit'
import { type Principal, requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { document, documentReview, knowledgeBase } from '@sim/db/schema'
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import {
  type CursorKey,
  keysetOrderBy,
  keysetPage,
  resumeKeyset,
  textKey,
  timestampKey,
} from '@/lib/api/list-query'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { defineWorkspaceOperation } from '@/lib/core/application/workspace-operation'
import type { DbOrTx } from '@/lib/db/types'
import {
  archiveAwaitingDocumentsTx,
  archiveDateFor,
  awaitingConditions,
  knowledgeBaseIsLive,
  reviewDocumentColumns,
} from '@/lib/knowledge/documents/unused-review'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import { getUserEntityPermissions } from '@/lib/workspaces/permissions/utils'

/**
 * Answering the unused document review. Signed-in people only: the review is answered on its
 * page, never through an API key, a workflow, or Copilot. Write access is the floor; within it,
 * a person answers for the documents they uploaded and an admin for every document.
 */
function reviewOperation<const Verb extends string>(verb: Verb) {
  return defineWorkspaceOperation({
    id: `knowledge.documents.review.${verb}`,
    minimumRole: 'write',
    workspaceApiKey: 'deny',
    capability: 'knowledge.use',
    principalKinds: ['session'],
  })
}

export const documentReviewOperations = {
  list: reviewOperation('list'),
  keep: reviewOperation('keep'),
  remove: reviewOperation('remove'),
  restore: reviewOperation('restore'),
} as const

interface WorkspaceInput {
  workspaceId: string
}

interface AnswerInput extends WorkspaceInput {
  documentIds: string[]
}

const resolveAnswerContext = ({ input }: { input: AnswerInput }) =>
  resolveActiveWorkspaceApplicationContext(input.workspaceId)

/** The uploader the caller answers for, or undefined when they are an admin and answer for all. */
async function answerableUploader(
  principal: Principal,
  workspaceId: string
): Promise<string | undefined> {
  const userId = requirePrincipalSubjectUserId(principal)
  const permission = await getUserEntityPermissions(userId, 'workspace', workspaceId)
  return permission === 'admin' ? undefined : userId
}

/** Of `documentIds`, those in the workspace that `uploader` uploaded, or any when undefined. */
async function answerableDocumentIds(
  executor: DbOrTx,
  uploader: string | undefined,
  { workspaceId, documentIds }: AnswerInput
): Promise<string[]> {
  const rows = await executor
    .select({ id: document.id })
    .from(document)
    .innerJoin(knowledgeBase, eq(knowledgeBase.id, document.knowledgeBaseId))
    .where(
      and(
        inArray(document.id, documentIds),
        eq(knowledgeBase.workspaceId, workspaceId),
        uploader ? eq(document.uploadedBy, uploader) : undefined
      )
    )
  return rows.map((row) => row.id)
}

function auditEntries(
  action: (typeof AuditAction)[keyof typeof AuditAction],
  verb: string,
  { documentIds }: { documentIds: string[] }
) {
  if (documentIds.length === 0) return []
  return {
    action,
    resourceType: AuditResourceType.DOCUMENT,
    resourceName: `${documentIds.length} document(s)`,
    description: `${verb} ${documentIds.length} unused document(s) from the review`,
    metadata: { documentIds },
  }
}

interface PageInput extends WorkspaceInput {
  limit: number
  cursorKeys?: CursorKey[]
}

const resolvePageContext = ({ input }: { input: PageInput }) =>
  resolveActiveWorkspaceApplicationContext(input.workspaceId)

type AwaitingRow = { id: string; requestedAt: Date | null }

/** Oldest request first, then document id. */
const AWAITING_KEYS = [
  timestampKey<AwaitingRow>(documentReview.requestedAt, (row) => row.requestedAt ?? new Date(0)),
  textKey<AwaitingRow>(documentReview.documentId, (row) => row.id),
]

/**
 * One page of the documents awaiting the caller's answer, oldest request first, with when each is
 * archived without one.
 */
export const listDocumentReview = defineAuthorizedWorkspaceUseCase({
  operation: documentReviewOperations.list,
  resolveContext: resolvePageContext,
  authorizationOptions: {},
  async execute({ context, input, principal }) {
    const uploader = await answerableUploader(principal, context.workspaceId)
    const rows = await db
      .select(reviewDocumentColumns)
      .from(documentReview)
      .innerJoin(document, eq(document.id, documentReview.documentId))
      .innerJoin(knowledgeBase, eq(knowledgeBase.id, document.knowledgeBaseId))
      .where(
        and(
          ...awaitingConditions(context.workspaceId),
          uploader ? eq(document.uploadedBy, uploader) : undefined,
          resumeKeyset(AWAITING_KEYS, input.cursorKeys, 'asc')
        )
      )
      .orderBy(...keysetOrderBy(AWAITING_KEYS, 'asc'))
      .limit(input.limit + 1)
    const page = keysetPage(AWAITING_KEYS, rows, input.limit)
    return {
      ...page,
      data: page.data.map((doc) => ({
        ...doc,
        date: doc.requestedAt ? archiveDateFor(doc.requestedAt) : null,
      })),
    }
  },
})

type ArchivedRow = { id: string; date: Date | null }

/** Newest archive first, then document id. */
const ARCHIVED_KEYS = [
  timestampKey<ArchivedRow>(documentReview.archivedAt, (row) => row.date ?? new Date(0)),
  textKey<ArchivedRow>(documentReview.documentId, (row) => row.id),
]

/** One page of the documents the review archived that the caller may restore, newest first. */
export const listArchivedReviewDocuments = defineAuthorizedWorkspaceUseCase({
  operation: documentReviewOperations.list,
  resolveContext: resolvePageContext,
  authorizationOptions: {},
  async execute({ context, input, principal }) {
    const uploader = await answerableUploader(principal, context.workspaceId)
    const rows = await db
      .select({ ...reviewDocumentColumns, date: documentReview.archivedAt })
      .from(knowledgeBase)
      .innerJoin(documentReview, eq(documentReview.knowledgeBaseId, knowledgeBase.id))
      .innerJoin(document, eq(document.id, documentReview.documentId))
      .where(
        and(
          eq(knowledgeBase.workspaceId, context.workspaceId),
          isNull(knowledgeBase.deletedAt),
          isNotNull(documentReview.archivedAt),
          uploader ? eq(document.uploadedBy, uploader) : undefined,
          isNotNull(document.archivedAt),
          isNull(document.deletedAt),
          resumeKeyset(ARCHIVED_KEYS, input.cursorKeys, 'desc')
        )
      )
      .orderBy(...keysetOrderBy(ARCHIVED_KEYS, 'desc'))
      .limit(input.limit + 1)
    return keysetPage(ARCHIVED_KEYS, rows, input.limit)
  },
})

/** Narrows a review update to reviews whose knowledge base is now in `workspaceId`. */
function reviewInWorkspace(workspaceId: string) {
  return inArray(
    documentReview.knowledgeBaseId,
    db
      .select({ id: knowledgeBase.id })
      .from(knowledgeBase)
      .where(eq(knowledgeBase.workspaceId, workspaceId))
  )
}

/** Keep: stops awaiting an answer and restarts the unused period from now. */
export const keepReviewedDocuments = defineAuthorizedWorkspaceUseCase({
  operation: documentReviewOperations.keep,
  resolveContext: resolveAnswerContext,
  authorizationOptions: {},
  async execute({ context, input, principal }) {
    const uploader = await answerableUploader(principal, input.workspaceId)
    const ids = await answerableDocumentIds(db, uploader, input)
    if (ids.length === 0) return { documentIds: [] }
    const kept = await db
      .update(documentReview)
      .set({ keptAt: sql`now()`, requestedAt: null })
      .where(
        and(
          inArray(documentReview.documentId, ids),
          reviewInWorkspace(context.workspaceId),
          isNotNull(documentReview.requestedAt),
          isNull(documentReview.archivedAt)
        )
      )
      .returning({ id: documentReview.documentId })
    return { documentIds: kept.map((row) => row.id) }
  },
  projectAudit: ({ result }) => auditEntries(AuditAction.DOCUMENT_KEPT, 'Kept', result),
})

/** Remove: archives awaiting documents now, restorable from the review page. */
export const removeReviewedDocuments = defineAuthorizedWorkspaceUseCase({
  operation: documentReviewOperations.remove,
  resolveContext: resolveAnswerContext,
  authorizationOptions: {},
  async execute({ input, principal }) {
    const uploader = await answerableUploader(principal, input.workspaceId)
    const ids = await answerableDocumentIds(db, uploader, input)
    const archived = await db.transaction((tx) => archiveAwaitingDocumentsTx(tx, ids, 'removed'))
    return { documentIds: archived }
  },
  projectAudit: ({ result }) => auditEntries(AuditAction.DOCUMENT_ARCHIVED, 'Archived', result),
})

/**
 * Restore: brings back documents the review archived and restarts their unused period. A document
 * whose knowledge base is deleted stays archived until the base is restored.
 */
export const restoreReviewedDocuments = defineAuthorizedWorkspaceUseCase({
  operation: documentReviewOperations.restore,
  resolveContext: resolveAnswerContext,
  authorizationOptions: {},
  async execute({ context, input, principal }) {
    const uploader = await answerableUploader(principal, input.workspaceId)
    const restored = await db.transaction(async (tx) => {
      const ids = await answerableDocumentIds(tx, uploader, input)
      if (ids.length === 0) return []
      const locked = await tx
        .select({ documentId: documentReview.documentId })
        .from(documentReview)
        .where(
          and(
            inArray(documentReview.documentId, ids),
            reviewInWorkspace(context.workspaceId),
            isNotNull(documentReview.archivedAt)
          )
        )
        .orderBy(asc(documentReview.documentId))
        .for('update')
      if (locked.length === 0) return []
      const lockedIds = locked.map((row) => row.documentId)
      await tx
        .update(document)
        .set({ archivedAt: null })
        .where(
          and(
            inArray(document.id, lockedIds),
            isNotNull(document.archivedAt),
            isNull(document.deletedAt),
            knowledgeBaseIsLive()
          )
        )
      /** Also clears a marker whose document something else already unarchived. */
      const released = await tx
        .update(documentReview)
        .set({ archivedAt: null, requestedAt: null, keptAt: sql`now()` })
        .where(
          and(
            inArray(documentReview.documentId, lockedIds),
            sql`EXISTS (SELECT 1 FROM ${document} WHERE ${document.id} = ${documentReview.documentId} AND ${document.archivedAt} IS NULL AND ${document.deletedAt} IS NULL)`
          )
        )
        .returning({ id: documentReview.documentId })
      return released.map((row) => row.id)
    })
    return { documentIds: restored }
  },
  projectAudit: ({ result }) => auditEntries(AuditAction.DOCUMENT_RESTORED, 'Restored', result),
})
