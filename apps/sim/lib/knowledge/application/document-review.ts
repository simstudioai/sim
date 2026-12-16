import { AuditAction, AuditResourceType } from '@sim/audit'
import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { document, documentReview, knowledgeBase } from '@sim/db/schema'
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { defineWorkspaceOperation } from '@/lib/core/application/workspace-operation'
import type { DbOrTx } from '@/lib/db/types'
import {
  archiveAwaitingDocumentsTx,
  listAwaitingDocuments,
  UNUSED_DOCUMENT_ANSWER_DAYS,
} from '@/lib/knowledge/documents/unused-review'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import { getUserEntityPermissions } from '@/lib/workspaces/permissions/utils'

const DAY_MS = 24 * 60 * 60 * 1000

/** Archived documents the review page lists, newest first. */
const ARCHIVED_LIST_LIMIT = 1_000

/**
 * Answering the unused document review. Signed-in people only: the review is answered on its
 * page, never through an API key, a workflow, or Copilot. Write access is the floor; within it,
 * a person answers for the documents they uploaded and an admin for every document.
 */
export const documentReviewOperations = {
  list: defineWorkspaceOperation({
    id: 'knowledge.documents.review.list',
    minimumRole: 'write',
    workspaceApiKey: 'deny',
    capability: 'knowledge.use',
    principalKinds: ['session'],
  }),
  keep: defineWorkspaceOperation({
    id: 'knowledge.documents.review.keep',
    minimumRole: 'write',
    workspaceApiKey: 'deny',
    capability: 'knowledge.use',
    principalKinds: ['session'],
  }),
  remove: defineWorkspaceOperation({
    id: 'knowledge.documents.review.remove',
    minimumRole: 'write',
    workspaceApiKey: 'deny',
    capability: 'knowledge.use',
    principalKinds: ['session'],
  }),
  restore: defineWorkspaceOperation({
    id: 'knowledge.documents.review.restore',
    minimumRole: 'write',
    workspaceApiKey: 'deny',
    capability: 'knowledge.use',
    principalKinds: ['session'],
  }),
} as const

interface WorkspaceInput {
  workspaceId: string
}

interface AnswerInput extends WorkspaceInput {
  documentIds: string[]
}

const resolveContext = ({ input }: { input: WorkspaceInput }) =>
  resolveActiveWorkspaceApplicationContext(input.workspaceId)

const resolveAnswerContext = ({ input }: { input: AnswerInput }) =>
  resolveActiveWorkspaceApplicationContext(input.workspaceId)

/** The uploader the caller may answer for, or null when they are an admin and answer for all. */
async function answerableUploader(userId: string, workspaceId: string): Promise<string | null> {
  const permission = await getUserEntityPermissions(userId, 'workspace', workspaceId)
  return permission === 'admin' ? null : userId
}

/** Of `documentIds`, those in the workspace that `uploader` (or anyone, when null) uploaded. */
async function answerableDocumentIds(
  executor: DbOrTx,
  workspaceId: string,
  documentIds: string[],
  uploader: string | null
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

function auditEntry(
  action: (typeof AuditAction)[keyof typeof AuditAction],
  verb: string,
  documentIds: string[]
) {
  return {
    action,
    resourceType: AuditResourceType.DOCUMENT,
    resourceName: `${documentIds.length} document(s)`,
    description: `${verb} ${documentIds.length} unused document(s) from the review`,
    metadata: { documentIds },
  }
}

/** The documents awaiting the caller's answer, and those the review archived that they may restore. */
export const listDocumentReview = defineAuthorizedWorkspaceUseCase({
  operation: documentReviewOperations.list,
  resolveContext,
  authorizationOptions: {},
  async execute({ context, principal }) {
    const uploader = await answerableUploader(
      requirePrincipalSubjectUserId(principal),
      context.workspaceId
    )
    const [awaiting, archived] = await Promise.all([
      listAwaitingDocuments(context.workspaceId),
      db
        .select({
          id: document.id,
          filename: document.filename,
          knowledgeBaseId: knowledgeBase.id,
          knowledgeBaseName: knowledgeBase.name,
          uploadedBy: document.uploadedBy,
          uploadedAt: document.uploadedAt,
          archivedAt: documentReview.archivedAt,
        })
        .from(documentReview)
        .innerJoin(document, eq(document.id, documentReview.documentId))
        .innerJoin(knowledgeBase, eq(knowledgeBase.id, document.knowledgeBaseId))
        .where(
          and(
            eq(documentReview.workspaceId, context.workspaceId),
            isNotNull(documentReview.archivedAt),
            eq(knowledgeBase.workspaceId, context.workspaceId),
            isNotNull(document.archivedAt),
            isNull(document.deletedAt),
            isNull(knowledgeBase.deletedAt)
          )
        )
        .orderBy(desc(documentReview.archivedAt), desc(document.id))
        .limit(ARCHIVED_LIST_LIMIT),
    ])
    const mine = <T extends { uploadedBy: string | null }>(doc: T) =>
      uploader === null || doc.uploadedBy === uploader
    return {
      awaiting: awaiting.filter(mine).map((doc) => ({
        ...doc,
        archivesAt: doc.requestedAt
          ? new Date(doc.requestedAt.getTime() + UNUSED_DOCUMENT_ANSWER_DAYS * DAY_MS)
          : null,
        archivedAt: null,
      })),
      archived: archived.filter(mine).map((doc) => ({ ...doc, archivesAt: null })),
    }
  },
})

/** Keep: stops awaiting an answer and restarts the unused period from now. */
export const keepReviewedDocuments = defineAuthorizedWorkspaceUseCase({
  operation: documentReviewOperations.keep,
  resolveContext: resolveAnswerContext,
  authorizationOptions: {},
  async execute({ context, input, principal }) {
    const uploader = await answerableUploader(
      requirePrincipalSubjectUserId(principal),
      context.workspaceId
    )
    const ids = await answerableDocumentIds(db, context.workspaceId, input.documentIds, uploader)
    if (ids.length === 0) return { documentIds: [] }
    const kept = await db
      .update(documentReview)
      .set({ keptAt: sql`now()`, requestedAt: null })
      .where(
        and(
          inArray(documentReview.documentId, ids),
          eq(documentReview.workspaceId, context.workspaceId),
          isNotNull(documentReview.requestedAt),
          isNull(documentReview.archivedAt)
        )
      )
      .returning({ id: documentReview.documentId })
    return { documentIds: kept.map((row) => row.id) }
  },
  projectAudit: ({ result }) =>
    result.documentIds.length > 0
      ? auditEntry(AuditAction.DOCUMENT_KEPT, 'Kept', result.documentIds)
      : [],
})

/** Remove: archives awaiting documents now, restorable from the review page. */
export const removeReviewedDocuments = defineAuthorizedWorkspaceUseCase({
  operation: documentReviewOperations.remove,
  resolveContext: resolveAnswerContext,
  authorizationOptions: {},
  async execute({ context, input, principal }) {
    const uploader = await answerableUploader(
      requirePrincipalSubjectUserId(principal),
      context.workspaceId
    )
    const ids = await answerableDocumentIds(db, context.workspaceId, input.documentIds, uploader)
    const archived = await db.transaction((tx) => archiveAwaitingDocumentsTx(tx, ids, 'removed'))
    return { documentIds: archived }
  },
  projectAudit: ({ result }) =>
    result.documentIds.length > 0
      ? auditEntry(AuditAction.DOCUMENT_ARCHIVED, 'Archived', result.documentIds)
      : [],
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
    const uploader = await answerableUploader(
      requirePrincipalSubjectUserId(principal),
      context.workspaceId
    )
    const restored = await db.transaction(async (tx) => {
      const ids = await answerableDocumentIds(tx, context.workspaceId, input.documentIds, uploader)
      if (ids.length === 0) return []
      const locked = await tx
        .select({ documentId: documentReview.documentId })
        .from(documentReview)
        .where(
          and(
            inArray(documentReview.documentId, ids),
            eq(documentReview.workspaceId, context.workspaceId),
            isNotNull(documentReview.archivedAt)
          )
        )
        .orderBy(documentReview.documentId)
        .for('update')
      if (locked.length === 0) return []
      const rows = await tx
        .update(document)
        .set({ archivedAt: null })
        .where(
          and(
            inArray(
              document.id,
              locked.map((row) => row.documentId)
            ),
            isNotNull(document.archivedAt),
            isNull(document.deletedAt),
            sql`EXISTS (SELECT 1 FROM ${knowledgeBase} WHERE ${knowledgeBase.id} = ${document.knowledgeBaseId} AND ${knowledgeBase.deletedAt} IS NULL)`
          )
        )
        .returning({ id: document.id })
      const restoredIds = rows.map((row) => row.id)
      if (restoredIds.length > 0) {
        await tx
          .update(documentReview)
          .set({ archivedAt: null, requestedAt: null, keptAt: sql`now()` })
          .where(inArray(documentReview.documentId, restoredIds))
      }
      return restoredIds
    })
    return { documentIds: restored }
  },
  projectAudit: ({ result }) =>
    result.documentIds.length > 0
      ? auditEntry(AuditAction.DOCUMENT_RESTORED, 'Restored', result.documentIds)
      : [],
})
