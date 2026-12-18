import {
  document,
  knowledgeBase,
  knowledgeBaseImport,
  knowledgeConnector,
  workspaceFiles,
} from '@sim/db/schema'
import { and, eq, exists, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import { connectorSyncInFlightCondition } from '@/lib/knowledge/connectors/sync-lock'
import { activeDocumentProcessingCondition } from '@/lib/knowledge/documents/processing-recovery-policy'
import { liveKnowledgeImportCondition } from '@/lib/knowledge/transfer/import-jobs'

/**
 * The knowledge bases among `knowledgeBaseIds` with work in flight: an import still writing, a
 * document whose indexing may still run, or a connector sync, content or members-mode, that is
 * queued or running. That work is billed to the base's current workspace, so it fails once the base
 * is in another, and a move waits for it. Work that died holds nothing: a sync whose lease went
 * stale is reclaimed by the scheduler, stalled indexing by recovery, and a stalled import by the
 * stale-job janitor, wherever the base is by then. The caller holds the bases' row locks, which
 * exclude new documents and new sync claims.
 */
export async function findKnowledgeBasesWithWorkInFlightInTx(
  tx: DbTransaction,
  knowledgeBaseIds: readonly string[]
): Promise<Set<string>> {
  if (knowledgeBaseIds.length === 0) return new Set()
  const now = new Date()
  const rows = await tx
    .select({ id: knowledgeBase.id })
    .from(knowledgeBase)
    .where(
      and(
        inArray(knowledgeBase.id, [...knowledgeBaseIds]),
        or(
          exists(
            tx
              .select({ one: sql`1` })
              .from(knowledgeBaseImport)
              .where(
                and(
                  /** The runner creates the base under the import's id before it links it. */
                  or(
                    eq(knowledgeBaseImport.knowledgeBaseId, knowledgeBase.id),
                    eq(knowledgeBaseImport.id, knowledgeBase.id)
                  ),
                  liveKnowledgeImportCondition(now)
                )
              )
          ),
          exists(
            tx
              .select({ one: sql`1` })
              .from(document)
              .where(
                and(
                  eq(document.knowledgeBaseId, knowledgeBase.id),
                  activeDocumentProcessingCondition(now)
                )
              )
          ),
          exists(
            tx
              .select({ one: sql`1` })
              .from(knowledgeConnector)
              .where(
                and(
                  eq(knowledgeConnector.knowledgeBaseId, knowledgeBase.id),
                  connectorSyncInFlightCondition(now)
                )
              )
          )
        )
      )
    )
  return new Set(rows.map(({ id }) => id))
}

/**
 * Bytes a knowledge base holds on its workspace's storage ledger. The caller holds the base's row
 * lock, which excludes concurrent document insertion.
 */
export async function readKnowledgeBaseStorageBytesInTx(
  tx: DbTransaction,
  knowledgeBaseId: string
): Promise<number> {
  const [billableStorage] = await tx
    .select({
      bytes: sql<number>`COALESCE(SUM(${document.fileSize}), 0)`,
    })
    .from(document)
    .where(
      and(
        eq(document.knowledgeBaseId, knowledgeBaseId),
        isNull(document.connectorId),
        isNull(document.deletedAt)
      )
    )
    .limit(1)
  /** A detaching connector's reservation is already on this workspace's ledger. */
  const [reservedStorage] = await tx
    .select({
      bytes: sql<number>`COALESCE(SUM(${knowledgeConnector.detachReservedBytes}), 0)`,
    })
    .from(knowledgeConnector)
    .where(
      and(
        eq(knowledgeConnector.knowledgeBaseId, knowledgeBaseId),
        isNotNull(knowledgeConnector.detachedAt)
      )
    )
  return Number(billableStorage?.bytes ?? 0) + Number(reservedStorage?.bytes ?? 0)
}

/**
 * Points a moved knowledge base's stored files at its new workspace, and at `userId` when the base
 * changes owner too. Moves only bindings currently owned by the base's old workspace.
 */
export async function rebindKnowledgeBaseFilesInTx(
  tx: DbTransaction,
  move: {
    knowledgeBaseId: string
    sourceWorkspaceId: string
    targetWorkspaceId: string
    userId?: string
  }
): Promise<void> {
  await tx
    .update(workspaceFiles)
    .set({
      workspaceId: move.targetWorkspaceId,
      ...(move.userId === undefined ? {} : { userId: move.userId }),
    })
    .where(
      and(
        eq(workspaceFiles.context, 'knowledge-base'),
        eq(workspaceFiles.workspaceId, move.sourceWorkspaceId),
        isNull(workspaceFiles.deletedAt),
        exists(
          tx
            .select({ one: sql`1` })
            .from(document)
            .where(
              and(
                eq(document.knowledgeBaseId, move.knowledgeBaseId),
                isNotNull(document.storageKey),
                eq(document.storageKey, workspaceFiles.key)
              )
            )
        )
      )
    )
}
