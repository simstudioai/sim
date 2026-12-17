import { document, knowledgeConnector, workspaceFiles } from '@sim/db/schema'
import { and, eq, exists, isNotNull, isNull, sql } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'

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
