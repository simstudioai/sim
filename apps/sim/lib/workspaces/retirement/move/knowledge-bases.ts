import {
  credential,
  document,
  knowledgeBase,
  knowledgeBaseImport,
  knowledgeConnector,
  pinnedItem,
} from '@sim/db/schema'
import { and, asc, count, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import type { RetiredItemBlocker } from '@/lib/api/contracts/v2/retired-workspaces'
import type { DbTransaction } from '@/lib/db/types'
import {
  CONNECTOR_SYNC_STALE_LOCK_TTL_MS,
  CREDENTIAL_REMOVED_SYNC_ERROR,
} from '@/lib/knowledge/connectors/sync-limits'
import { buildSyncUnscheduledUpdate } from '@/lib/knowledge/connectors/sync-lock'
import { activeDocumentProcessingCondition } from '@/lib/knowledge/documents/processing-recovery-policy'
import {
  readKnowledgeBaseStorageBytesInTx,
  rebindKnowledgeBaseFilesInTx,
} from '@/lib/knowledge/rehome'
import { freeName, type MoveScope } from '@/lib/workspaces/retirement/move/scope'

/**
 * Stored documents one request may carry. Each has a file row naming its workspace, which has to
 * change together with the base, so this bounds the transaction.
 */
const MAX_STORED_DOCUMENTS = 50_000

/** An account a moved item no longer uses. */
export interface ClearedCredential {
  id: string
  name: string
}

type LockedKnowledgeBase = Pick<typeof knowledgeBase.$inferSelect, 'id' | 'name' | 'isSearchIndex'>

/** Locks the requested knowledge bases that are in the source workspace. */
export async function lockKnowledgeBases(
  tx: DbTransaction,
  sourceWorkspaceId: string,
  ids: readonly string[]
): Promise<LockedKnowledgeBase[]> {
  if (ids.length === 0) return []
  return tx
    .select({
      id: knowledgeBase.id,
      name: knowledgeBase.name,
      isSearchIndex: knowledgeBase.isSearchIndex,
    })
    .from(knowledgeBase)
    .where(
      and(
        inArray(knowledgeBase.id, [...ids]),
        eq(knowledgeBase.workspaceId, sourceWorkspaceId),
        isNull(knowledgeBase.deletedAt)
      )
    )
    .orderBy(asc(knowledgeBase.id))
    .for('update')
}

/** A connector of a base being moved, with its account when that belongs to a workspace. */
interface MovingConnector {
  knowledgeBaseId: string
  connectorType: string
  accessMode: string
  detachedAt: Date | null
  isSyncing: boolean
  credentialId: string | null
  credentialName: string | null
  credentialOrganizationId: string | null
}

/**
 * The account a connector would leave behind. One the organization owns serves every workspace. A
 * connector that holds its own API key needs nothing: the key is part of it and moves with it, as
 * it does when the whole workspace is transferred. A disconnected connector uses no account, and
 * {@link rehomeKnowledgeBases} makes it forget the old one.
 */
function missingCredential(connector: MovingConnector): RetiredItemBlocker['missing'] {
  if (
    connector.detachedAt ||
    !connector.credentialId ||
    connector.credentialOrganizationId !== null
  ) {
    return []
  }
  return [
    {
      kind: 'credential',
      id: connector.credentialId,
      name: connector.credentialName ?? connector.connectorType,
    },
  ]
}

/**
 * The knowledge bases that cannot move, each with the first reason that applies, and the accounts
 * to clear from those that move without them. A connector's account is always clearable: the
 * connector is the only thing that names it.
 */
export async function findKnowledgeBaseBlockers(
  tx: DbTransaction,
  bases: readonly LockedKnowledgeBase[],
  clearCredentials: boolean
): Promise<{ blockers: RetiredItemBlocker[]; clearings: Map<string, ClearedCredential[]> }> {
  const clearings = new Map<string, ClearedCredential[]>()
  if (bases.length === 0) return { blockers: [], clearings }
  const ids = bases.map((base) => base.id)
  const connectors = await readConnectors(tx, ids)
  const importing = await findImporting(tx, ids)
  const indexing = await findIndexing(tx, ids)
  const stored = await countStoredDocuments(tx, ids)
  const isTooLarge = (id: string) => (stored.get(id) ?? 0) > MAX_STORED_DOCUMENTS
  const total = ids.reduce((sum, id) => sum + (isTooLarge(id) ? 0 : (stored.get(id) ?? 0)), 0)

  const blockers = bases.flatMap((base): RetiredItemBlocker[] => {
    const own = connectors.filter((connector) => connector.knowledgeBaseId === base.id)
    const missing = [
      ...new Map(own.flatMap(missingCredential).map((entry) => [entry.id, entry])).values(),
    ]
    const clearing = clearCredentials && missing.length > 0
    const reason = base.isSearchIndex
      ? 'search_index'
      : own.some((connector) => connector.accessMode !== 'workspace')
        ? 'source_permissions'
        : missing.length > 0 && !clearing
          ? 'missing_dependency'
          : isTooLarge(base.id)
            ? 'too_large'
            : importing.has(base.id) ||
                indexing.has(base.id) ||
                own.some((connector) => connector.isSyncing)
              ? 'busy'
              : total > MAX_STORED_DOCUMENTS && stored.get(base.id)
                ? 'too_many_documents'
                : null
    if (reason === null) {
      if (clearing)
        clearings.set(
          base.id,
          missing.map(({ id, name }) => ({ id, name }))
        )
      return []
    }
    return [
      {
        kind: 'knowledge_base',
        id: base.id,
        name: base.name,
        reason,
        missing: reason === 'missing_dependency' ? missing : [],
        clearable: reason === 'missing_dependency',
      },
    ]
  })
  return { blockers, clearings }
}

/** The knowledge bases that an import is still writing to. */
async function findImporting(tx: DbTransaction, knowledgeBaseIds: string[]): Promise<Set<string>> {
  const rows = await tx
    .select({ id: knowledgeBaseImport.knowledgeBaseId })
    .from(knowledgeBaseImport)
    .where(
      and(
        inArray(knowledgeBaseImport.knowledgeBaseId, knowledgeBaseIds),
        eq(knowledgeBaseImport.status, 'running')
      )
    )
  return new Set(rows.flatMap(({ id }) => (id === null ? [] : [id])))
}

/**
 * The knowledge bases with a document whose indexing may still run. That work is billed to the old
 * workspace, so it would fail once the base is in another. Work that died cannot hold a base here.
 */
async function findIndexing(tx: DbTransaction, knowledgeBaseIds: string[]): Promise<Set<string>> {
  const rows = await tx
    .selectDistinct({ id: document.knowledgeBaseId })
    .from(document)
    .where(
      and(
        inArray(document.knowledgeBaseId, knowledgeBaseIds),
        activeDocumentProcessingCondition(new Date())
      )
    )
  return new Set(rows.map(({ id }) => id))
}

/**
 * A queued sync counts as running: it is billed to the old workspace, so it would fail once the base
 * is in another. One whose lease has gone stale is dead, and the scheduler reclaims it after the move.
 */
function readConnectors(tx: DbTransaction, knowledgeBaseIds: string[]): Promise<MovingConnector[]> {
  const staleBefore = new Date(Date.now() - CONNECTOR_SYNC_STALE_LOCK_TTL_MS)
  return tx
    .select({
      knowledgeBaseId: knowledgeConnector.knowledgeBaseId,
      connectorType: knowledgeConnector.connectorType,
      accessMode: knowledgeConnector.accessMode,
      detachedAt: knowledgeConnector.detachedAt,
      isSyncing: sql<boolean>`${knowledgeConnector.status} IN ('pending', 'syncing')
        AND COALESCE(${knowledgeConnector.syncLockLeaseAt}, ${knowledgeConnector.updatedAt})
          > ${sql.param(staleBefore, knowledgeConnector.syncLockLeaseAt)}`,
      credentialId: knowledgeConnector.credentialId,
      credentialName: credential.displayName,
      credentialOrganizationId: credential.organizationId,
    })
    .from(knowledgeConnector)
    .leftJoin(credential, eq(credential.id, knowledgeConnector.credentialId))
    .where(
      and(
        inArray(knowledgeConnector.knowledgeBaseId, knowledgeBaseIds),
        isNull(knowledgeConnector.archivedAt),
        isNull(knowledgeConnector.deletedAt)
      )
    )
    .orderBy(asc(knowledgeConnector.createdAt), asc(knowledgeConnector.id))
}

/** Stored documents by knowledge base, each counted no further than is past what may move. */
async function countStoredDocuments(
  tx: DbTransaction,
  knowledgeBaseIds: string[]
): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  for (const id of knowledgeBaseIds) {
    const counted = tx
      .select({ one: sql`1`.as('one') })
      .from(document)
      .where(and(eq(document.knowledgeBaseId, id), isNotNull(document.storageKey)))
      .limit(MAX_STORED_DOCUMENTS + 1)
      .as('counted')
    const [row] = await tx.select({ n: count() }).from(counted)
    counts.set(id, row.n)
  }
  return counts
}

/**
 * Gives the knowledge bases to the target workspace, at its root because folders cannot change
 * workspace. Documents, chunks and connectors name only their base, so they follow it. The caller
 * holds the bases' row locks and then both workspaces'. Returns the bytes that move with them.
 */
export async function rehomeKnowledgeBases(
  tx: DbTransaction,
  { sourceWorkspaceId, targetWorkspaceId, ownerId }: MoveScope,
  bases: readonly LockedKnowledgeBase[],
  clearings: ReadonlyMap<string, readonly ClearedCredential[]>
): Promise<number> {
  if (bases.length === 0) return 0
  const ids = bases.map((base) => base.id)
  const now = new Date()
  /**
   * A connector whose account stays behind stops syncing until someone connects one here, as
   * when its account is deleted. Paused and disabled connectors keep their status.
   */
  for (const [knowledgeBaseId, credentials] of clearings) {
    await tx
      .update(knowledgeConnector)
      .set({
        ...buildSyncUnscheduledUpdate(now, CREDENTIAL_REMOVED_SYNC_ERROR),
        credentialId: null,
        status: sql`CASE WHEN ${knowledgeConnector.status} IN ('paused', 'disabled')
          THEN ${knowledgeConnector.status} ELSE 'error' END`,
      })
      .where(
        and(
          eq(knowledgeConnector.knowledgeBaseId, knowledgeBaseId),
          isNull(knowledgeConnector.detachedAt),
          inArray(
            knowledgeConnector.credentialId,
            credentials.map((credential) => credential.id)
          )
        )
      )
  }
  await tx
    .delete(pinnedItem)
    .where(and(eq(pinnedItem.resourceType, 'knowledge_base'), inArray(pinnedItem.resourceId, ids)))
  /** Restoring one checks no account, so it would sync here with one the old workspace holds. */
  await tx
    .update(knowledgeConnector)
    .set({ credentialId: null })
    .where(
      and(
        inArray(knowledgeConnector.knowledgeBaseId, ids),
        isNotNull(knowledgeConnector.detachedAt),
        sql`NOT EXISTS (SELECT 1 FROM ${credential}
          WHERE ${credential.id} = ${knowledgeConnector.credentialId}
            AND ${credential.organizationId} IS NOT NULL)`
      )
    )

  let storageBytes = 0
  for (const base of bases) {
    storageBytes += await readKnowledgeBaseStorageBytesInTx(tx, base.id)
    const name = await freeName(
      (copy) => (copy === 1 ? base.name : `${base.name} (${copy})`),
      async (candidate) => {
        const [taken] = await tx
          .select({ id: knowledgeBase.id })
          .from(knowledgeBase)
          .where(
            and(
              eq(knowledgeBase.workspaceId, targetWorkspaceId),
              eq(knowledgeBase.name, candidate),
              isNull(knowledgeBase.deletedAt)
            )
          )
          .limit(1)
        return taken !== undefined
      }
    )
    await tx
      .update(knowledgeBase)
      .set({
        workspaceId: targetWorkspaceId,
        folderId: null,
        userId: ownerId,
        name,
        updatedAt: now,
      })
      .where(eq(knowledgeBase.id, base.id))
    await rebindKnowledgeBaseFilesInTx(tx, {
      knowledgeBaseId: base.id,
      sourceWorkspaceId,
      targetWorkspaceId,
      userId: ownerId,
    })
  }
  return storageBytes
}
