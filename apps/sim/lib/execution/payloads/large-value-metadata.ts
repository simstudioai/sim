import { db, dbFor } from '@sim/db'
import {
  executionLargeValueDependencies,
  executionLargeValueReferences,
  executionLargeValues,
  memory,
  memoryArtifact,
  pausedExecutions,
  workflowExecutionLogs,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { chunkArray } from '@sim/utils/helpers'
import { and, eq, inArray, isNull, notInArray, type SQL, sql } from 'drizzle-orm'
import { consumeRowBudget } from '@/lib/cleanup/batch-delete'
import type { CleanupBudgets } from '@/lib/cleanup/limits'
import { collectLargeValueKeys } from '@/lib/execution/payloads/large-execution-value'

const logger = createLogger('LargeValueMetadata')

type LargeValueMetadataClient = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]

export const MAX_LARGE_VALUE_REFERENCES_PER_SCOPE = 5_000
const LARGE_VALUE_METADATA_WRITE_CHUNK_SIZE = 500
const LARGE_VALUE_METADATA_WORKSPACE_CHUNK_SIZE = 50
const LARGE_VALUE_METADATA_PRUNE_BATCH_SIZE = 1_000
const LARGE_VALUE_METADATA_PRUNE_MAX_ROWS_PER_TABLE = 5_000
export const LIVE_PAUSED_REFERENCE_STATUSES = ['paused', 'partially_resumed', 'cancelling'] as const

export interface LargeValueOwner {
  key: string
  workspaceId: string
  workflowId: string
  executionId: string
  size: number
}

export interface LargeValueReferenceScope {
  workspaceId?: string
  workflowId?: string | null
  executionId?: string
  source: 'execution_log' | 'paused_snapshot'
}

interface LargeValueStorageKeyParts {
  workspaceId: string
  workflowId: string
  executionId: string
}

export interface LargeValueMetadataPruneResult {
  referencesDeleted: number
  dependenciesDeleted: number
  tombstonesDeleted: number
}

interface PruneLargeValueMetadataOptions {
  budgets?: CleanupBudgets
  workspaceIds: string[]
  tombstonesDeletedBefore: Date
  batchSize?: number
  maxRowsPerTable?: number
  /** Client the prune DELETEs run on. Defaults to the global pool; cleanup jobs pass `dbFor('cleanup')`. */
  dbClient?: LargeValueMetadataClient
}

/** The parts of a stored value's key, or null for a key that is not one. */
export function parseLargeValueStorageKey(key: string): LargeValueStorageKeyParts | null {
  const parts = key.split('/')
  if (
    parts.length !== 5 ||
    parts[0] !== 'execution' ||
    !parts[1] ||
    !parts[2] ||
    !parts[3] ||
    !/^large-value-lv_[A-Za-z0-9_-]{12}\.json$/.test(parts[4])
  ) {
    return null
  }

  return {
    workspaceId: parts[1],
    workflowId: parts[2],
    executionId: parts[3],
  }
}

function getBoundedUniqueKeys(keys: string[], label: string): string[] {
  const uniqueKeys = Array.from(new Set(keys))
  if (uniqueKeys.length > MAX_LARGE_VALUE_REFERENCES_PER_SCOPE) {
    throw new Error(
      `${label} contains ${uniqueKeys.length} large value references, exceeding the limit of ${MAX_LARGE_VALUE_REFERENCES_PER_SCOPE}`
    )
  }
  return uniqueKeys
}

function getCount(rows: unknown): number {
  const [row] = Array.isArray(rows) ? rows : []
  if (!row || typeof row !== 'object' || !('count' in row)) {
    return 0
  }
  return Number((row as { count: unknown }).count) || 0
}

function collectStorageKeys(value: unknown): string[] {
  return collectLargeValueKeys(value).filter((key) => parseLargeValueStorageKey(key) !== null)
}

/** Every stored-value key `value` holds, whichever workspace it belongs to. */
export function collectLargeValueReferenceKeys(value: unknown): string[] {
  return getBoundedUniqueKeys(collectStorageKeys(value), 'Large value reference set')
}

/**
 * The stored-value keys `value` holds that belong to `workspaceId` (see
 * {@link filterKeysInWorkspace}); only those count toward the reference limit.
 */
export async function collectLargeValueReferenceKeysInWorkspace(
  value: unknown,
  workspaceId: string
): Promise<string[]> {
  return getBoundedUniqueKeys(
    await filterKeysInWorkspace(dbFor('exec'), collectStorageKeys(value), workspaceId),
    'Large value reference set'
  )
}

/**
 * The keys among `keys` that belong to `workspaceId`. A key names the workspace its run wrote it
 * in; a value whose workflow later moved out of a retired workspace keeps that key, and the move
 * re-stamps its metadata row, which then names the workspace it is in now. Any other key naming
 * another workspace has no row naming this one. The read gate and the reference bookkeeping both
 * decide by this rule, so a value a run may read is a value it may keep alive.
 */
async function filterKeysInWorkspace(
  client: LargeValueMetadataClient,
  keys: readonly string[],
  workspaceId: string
): Promise<string[]> {
  const owned: string[] = []
  const elsewhere: string[] = []
  for (const key of new Set(keys)) {
    const parsed = parseLargeValueStorageKey(key)
    if (!parsed) continue
    if (parsed.workspaceId === workspaceId) owned.push(key)
    else elsewhere.push(key)
  }
  for (const keyChunk of chunkArray(elsewhere, LARGE_VALUE_METADATA_WRITE_CHUNK_SIZE)) {
    const moved = await client
      .select({ key: executionLargeValues.key })
      .from(executionLargeValues)
      .where(
        and(
          inArray(executionLargeValues.key, keyChunk),
          eq(executionLargeValues.workspaceId, workspaceId),
          isNull(executionLargeValues.deletedAt)
        )
      )
    owned.push(...moved.map((row) => row.key))
  }
  return owned
}

/** Whether the stored value at `key` belongs to `workspaceId`; see {@link filterKeysInWorkspace}. */
export async function isLargeValueInWorkspace(key: string, workspaceId: string): Promise<boolean> {
  return (await filterKeysInWorkspace(dbFor('exec'), [key], workspaceId)).length > 0
}

async function getDependencyClosure(
  client: LargeValueMetadataClient,
  ownerKey: string,
  workspaceId: string,
  referencedKeys: string[]
): Promise<string[]> {
  const directKeys = getBoundedUniqueKeys(
    (await filterKeysInWorkspace(client, referencedKeys, workspaceId)).filter(
      (key) => key !== ownerKey
    ),
    'Large value dependency set'
  )

  if (directKeys.length === 0) {
    return []
  }

  const closureKeys = new Set(directKeys)
  let frontier = directKeys

  while (frontier.length > 0) {
    const nextFrontier: string[] = []

    for (const keyChunk of chunkArray(frontier, LARGE_VALUE_METADATA_WRITE_CHUNK_SIZE)) {
      const remainingBudget = MAX_LARGE_VALUE_REFERENCES_PER_SCOPE - closureKeys.size
      const rows = await client
        .selectDistinct({ childKey: executionLargeValueDependencies.childKey })
        .from(executionLargeValueDependencies)
        .where(
          and(
            eq(executionLargeValueDependencies.workspaceId, workspaceId),
            inArray(executionLargeValueDependencies.parentKey, keyChunk),
            notInArray(executionLargeValueDependencies.childKey, Array.from(closureKeys))
          )
        )
        .limit(remainingBudget + 1)

      for (const row of rows) {
        if (closureKeys.has(row.childKey)) {
          continue
        }
        closureKeys.add(row.childKey)
        nextFrontier.push(row.childKey)
        if (closureKeys.size > MAX_LARGE_VALUE_REFERENCES_PER_SCOPE) {
          throw new Error(
            `Large value dependency closure exceeds the limit of ${MAX_LARGE_VALUE_REFERENCES_PER_SCOPE}`
          )
        }
      }
    }

    frontier = nextFrontier
  }

  return Array.from(closureKeys)
}

/**
 * Holds the values at `keys` until the transaction ends and returns those already deleted, which can no
 * longer be used. Taken before recording a use, so that {@link claimUnusedLargeValues} either waits and
 * counts the use, or has already marked the value.
 */
async function holdLargeValues(
  tx: LargeValueMetadataClient,
  keys: readonly string[]
): Promise<Set<string>> {
  const deleted = new Set<string>()
  for (const keyChunk of chunkArray([...keys].sort(), LARGE_VALUE_METADATA_WRITE_CHUNK_SIZE)) {
    const values = await tx
      .select({ key: executionLargeValues.key, deletedAt: executionLargeValues.deletedAt })
      .from(executionLargeValues)
      .where(inArray(executionLargeValues.key, keyChunk))
      .orderBy(executionLargeValues.key)
      .for('key share')
    for (const value of values) if (value.deletedAt) deleted.add(value.key)
  }
  return deleted
}

export async function registerLargeValueOwner(
  owner: LargeValueOwner,
  referencedKeys: string[] = []
): Promise<boolean> {
  if (!Number.isFinite(owner.size) || owner.size <= 0) {
    return false
  }

  const parsed = parseLargeValueStorageKey(owner.key)
  if (
    !parsed ||
    parsed.workspaceId !== owner.workspaceId ||
    parsed.workflowId !== owner.workflowId ||
    parsed.executionId !== owner.executionId
  ) {
    logger.warn('Skipping large value owner registration for malformed storage key', {
      key: owner.key,
      workspaceId: owner.workspaceId,
      workflowId: owner.workflowId,
      executionId: owner.executionId,
    })
    return false
  }

  await dbFor('exec').transaction(async (tx) => {
    await tx
      .insert(executionLargeValues)
      .values({
        key: owner.key,
        workspaceId: owner.workspaceId,
        workflowId: owner.workflowId,
        ownerExecutionId: owner.executionId,
        size: Math.ceil(owner.size),
      })
      .onConflictDoNothing()

    const dependencyKeys = await getDependencyClosure(
      tx,
      owner.key,
      owner.workspaceId,
      referencedKeys
    )
    if (dependencyKeys.length === 0) {
      return
    }

    const deleted = await holdLargeValues(tx, dependencyKeys)
    for (const keyChunk of chunkArray(
      dependencyKeys.filter((key) => !deleted.has(key)),
      LARGE_VALUE_METADATA_WRITE_CHUNK_SIZE
    )) {
      await tx
        .insert(executionLargeValueDependencies)
        .values(
          keyChunk.map((childKey) => ({
            parentKey: owner.key,
            childKey,
            workspaceId: owner.workspaceId,
          }))
        )
        .onConflictDoNothing()
    }
  })

  return true
}

export async function replaceLargeValueReferenceKeysWithClient(
  client: LargeValueMetadataClient,
  scope: LargeValueReferenceScope,
  referenceKeys: string[]
): Promise<void> {
  const { workspaceId, workflowId, executionId, source } = scope
  if (!workspaceId || !executionId) {
    return
  }

  const keys = getBoundedUniqueKeys(
    await filterKeysInWorkspace(client, referenceKeys, workspaceId),
    'Large value reference set'
  )

  await client
    .delete(executionLargeValueReferences)
    .where(
      and(
        eq(executionLargeValueReferences.workspaceId, workspaceId),
        eq(executionLargeValueReferences.executionId, executionId),
        eq(executionLargeValueReferences.source, source)
      )
    )

  if (keys.length === 0) {
    return
  }

  const deleted = await holdLargeValues(client, keys)
  for (const keyChunk of chunkArray(
    keys.filter((key) => !deleted.has(key)),
    LARGE_VALUE_METADATA_WRITE_CHUNK_SIZE
  )) {
    await client
      .insert(executionLargeValueReferences)
      .values(
        keyChunk.map((key) => ({
          key,
          workspaceId,
          workflowId: workflowId ?? null,
          executionId,
          source,
        }))
      )
      .onConflictDoNothing()
  }
}

/**
 * Records that `scope`'s execution reads the stored value at `key`. The caller has admitted that
 * read in `scope.workspaceId` (`assertLargeValueRefAccess`), which decides by the same rule as
 * {@link filterKeysInWorkspace}, so the key is not looked up again. Returns false, and records nothing,
 * when the value is marked deleted.
 */
export async function addLargeValueReference(
  scope: LargeValueReferenceScope,
  key: string
): Promise<boolean> {
  const { workspaceId, workflowId, executionId, source } = scope
  if (!workspaceId || !executionId || !parseLargeValueStorageKey(key)) {
    return true
  }
  const execDb = dbFor('exec')

  const [existingRef] = await execDb
    .select({ deletedAt: executionLargeValues.deletedAt })
    .from(executionLargeValueReferences)
    .leftJoin(executionLargeValues, eq(executionLargeValues.key, executionLargeValueReferences.key))
    .where(
      and(
        eq(executionLargeValueReferences.workspaceId, workspaceId),
        eq(executionLargeValueReferences.executionId, executionId),
        eq(executionLargeValueReferences.source, source),
        eq(executionLargeValueReferences.key, key)
      )
    )
    .limit(1)

  /** A purge only marks a value whose recorded uses are of the runs it purges. */
  if (existingRef) {
    return existingRef.deletedAt === null
  }

  const existingRefs = await execDb
    .select({ key: executionLargeValueReferences.key })
    .from(executionLargeValueReferences)
    .where(
      and(
        eq(executionLargeValueReferences.workspaceId, workspaceId),
        eq(executionLargeValueReferences.executionId, executionId),
        eq(executionLargeValueReferences.source, source)
      )
    )
    .limit(MAX_LARGE_VALUE_REFERENCES_PER_SCOPE + 1)

  if (existingRefs.length >= MAX_LARGE_VALUE_REFERENCES_PER_SCOPE) {
    throw new Error(
      `Large value reference set contains at least ${existingRefs.length} references, exceeding the limit of ${MAX_LARGE_VALUE_REFERENCES_PER_SCOPE}`
    )
  }

  return execDb.transaction(async (tx) => {
    const deleted = await holdLargeValues(tx, [key])
    if (deleted.has(key)) {
      return false
    }
    await tx
      .insert(executionLargeValueReferences)
      .values({
        key,
        workspaceId,
        workflowId: workflowId ?? null,
        executionId,
        source,
      })
      .onConflictDoNothing()
    return true
  })
}

export async function markLargeValuesDeleted(
  keys: string[],
  dbClient: LargeValueMetadataClient = db
): Promise<void> {
  if (keys.length === 0) {
    return
  }

  await dbClient
    .update(executionLargeValues)
    .set({ deletedAt: new Date() })
    .where(inArray(executionLargeValues.key, keys))
}

async function pruneStaleReferences(
  workspaceIds: string[],
  batchSize: number,
  dbClient: LargeValueMetadataClient
): Promise<number> {
  // Empty input is a valid no-op, and `IN ()` is a syntax error whose failure the
  // cleanup job swallows — keep these total rather than relying on the caller.
  if (workspaceIds.length === 0) return 0
  const rows = await dbClient.execute<{ count: number }>(sql`
    WITH deleted AS (
      DELETE FROM ${executionLargeValueReferences} AS ref
      WHERE ref.ctid IN (
        SELECT ref.ctid
        FROM ${executionLargeValueReferences} AS ref
        WHERE ref.workspace_id IN ${workspaceIds}
          AND (
            (
              ref.source = 'execution_log'
              AND NOT EXISTS (
                SELECT 1
                FROM ${workflowExecutionLogs} AS wel
                WHERE wel.execution_id = ref.execution_id
              )
            )
            OR (
              ref.source = 'paused_snapshot'
              AND NOT EXISTS (
                SELECT 1
                FROM ${pausedExecutions} AS pe
                WHERE pe.execution_id = ref.execution_id
                  AND pe.status IN ${LIVE_PAUSED_REFERENCE_STATUSES}
              )
            )
            OR ref.source NOT IN ('execution_log', 'paused_snapshot')
          )
        LIMIT ${batchSize}
      )
      RETURNING ref.key
    )
    SELECT count(*)::int AS count FROM deleted
  `)
  return getCount(rows)
}

/**
 * Drops what links deleted values to those they were built from. The links of one that a run still owns
 * or references stay: a purge of that run that failed on an object finds the rest through them.
 */
async function pruneDeletedParentDependencies(
  workspaceIds: string[],
  batchSize: number,
  dbClient: LargeValueMetadataClient
): Promise<number> {
  // Empty input is a valid no-op, and `IN ()` is a syntax error whose failure the
  // cleanup job swallows — keep these total rather than relying on the caller.
  if (workspaceIds.length === 0) return 0
  const rows = await dbClient.execute<{ count: number }>(sql`
    WITH deleted AS (
      DELETE FROM ${executionLargeValueDependencies} AS dependency
      WHERE dependency.ctid IN (
        SELECT dependency.ctid
        FROM ${executionLargeValueDependencies} AS dependency
        WHERE dependency.workspace_id IN ${workspaceIds}
          AND (
            EXISTS (
              SELECT 1
              FROM ${executionLargeValues} AS parent_value
              WHERE parent_value.key = dependency.parent_key
                AND parent_value.deleted_at IS NOT NULL
                AND NOT EXISTS (
                  SELECT 1
                  FROM ${workflowExecutionLogs} AS owner_wel
                  WHERE owner_wel.execution_id = parent_value.owner_execution_id
                )
                AND NOT EXISTS (
                  SELECT 1
                  FROM ${executionLargeValueReferences} AS ref
                  WHERE ref.key = parent_value.key
                )
            )
            OR NOT EXISTS (
              SELECT 1
              FROM ${executionLargeValues} AS parent_value
              WHERE parent_value.key = dependency.parent_key
            )
          )
        LIMIT ${batchSize}
      )
      RETURNING dependency.parent_key
    )
    SELECT count(*)::int AS count FROM deleted
  `)
  return getCount(rows)
}

/**
 * Drops the records of values deleted before `deletedBefore`. One that a run still owns or references,
 * or that another value is still linked to, stays: a purge that failed on the object finds it again
 * through it.
 */
async function pruneDeletedLargeValueTombstones(
  workspaceIds: string[],
  deletedBefore: Date,
  batchSize: number,
  dbClient: LargeValueMetadataClient
): Promise<number> {
  // Empty input is a valid no-op, and `IN ()` is a syntax error whose failure the
  // cleanup job swallows — keep these total rather than relying on the caller.
  if (workspaceIds.length === 0) return 0
  const rows = await dbClient.execute<{ count: number }>(sql`
    WITH deleted AS (
      DELETE FROM ${executionLargeValues} AS value
      WHERE value.ctid IN (
        SELECT value.ctid
        FROM ${executionLargeValues} AS value
        WHERE value.workspace_id IN ${workspaceIds}
          AND value.deleted_at IS NOT NULL
          AND value.deleted_at < ${sql.param(deletedBefore, executionLargeValues.deletedAt)}
          AND NOT EXISTS (
            SELECT 1
            FROM ${executionLargeValueDependencies} AS dependency
            WHERE dependency.parent_key = value.key
          )
          AND NOT EXISTS (
            SELECT 1
            FROM ${executionLargeValueDependencies} AS dependency
            WHERE dependency.workspace_id = value.workspace_id
              AND dependency.child_key = value.key
          )
          AND NOT EXISTS (
            SELECT 1
            FROM ${executionLargeValueReferences} AS ref
            WHERE ref.key = value.key
          )
          AND NOT EXISTS (
            SELECT 1
            FROM ${workflowExecutionLogs} AS owner_wel
            WHERE owner_wel.execution_id = value.owner_execution_id
          )
        LIMIT ${batchSize}
      )
      RETURNING value.key
    )
    SELECT count(*)::int AS count FROM deleted
  `)
  return getCount(rows)
}

export async function pruneLargeValueMetadata({
  workspaceIds,
  tombstonesDeletedBefore,
  budgets,
  batchSize = LARGE_VALUE_METADATA_PRUNE_BATCH_SIZE,
  maxRowsPerTable = LARGE_VALUE_METADATA_PRUNE_MAX_ROWS_PER_TABLE,
  dbClient = db,
}: PruneLargeValueMetadataOptions): Promise<LargeValueMetadataPruneResult> {
  const result: LargeValueMetadataPruneResult = {
    referencesDeleted: 0,
    dependenciesDeleted: 0,
    tombstonesDeleted: 0,
  }
  if (workspaceIds.length === 0) return result

  for (const workspaceChunk of chunkArray(
    workspaceIds,
    LARGE_VALUE_METADATA_WORKSPACE_CHUNK_SIZE
  )) {
    const referencesRemaining = Math.min(
      maxRowsPerTable - result.referencesDeleted,
      budgets?.staleReferences.remaining ?? maxRowsPerTable
    )
    if (referencesRemaining > 0) {
      const deleted = await pruneStaleReferences(
        workspaceChunk,
        Math.min(batchSize, referencesRemaining),
        dbClient
      )
      consumeRowBudget(budgets?.staleReferences, deleted)
      result.referencesDeleted += deleted
    }

    const dependenciesRemaining = Math.min(
      maxRowsPerTable - result.dependenciesDeleted,
      budgets?.staleDependencies.remaining ?? maxRowsPerTable
    )
    if (dependenciesRemaining > 0) {
      const deleted = await pruneDeletedParentDependencies(
        workspaceChunk,
        Math.min(batchSize, dependenciesRemaining),
        dbClient
      )
      consumeRowBudget(budgets?.staleDependencies, deleted)
      result.dependenciesDeleted += deleted
    }

    const tombstonesRemaining = Math.min(
      maxRowsPerTable - result.tombstonesDeleted,
      budgets?.largeValueTombstones.remaining ?? maxRowsPerTable
    )
    if (tombstonesRemaining > 0) {
      const deleted = await pruneDeletedLargeValueTombstones(
        workspaceChunk,
        tombstonesDeletedBefore,
        Math.min(batchSize, tombstonesRemaining),
        dbClient
      )
      consumeRowBudget(budgets?.largeValueTombstones, deleted)
      result.tombstonesDeleted += deleted
    }

    if (
      result.referencesDeleted >= maxRowsPerTable &&
      result.dependenciesDeleted >= maxRowsPerTable &&
      result.tombstonesDeleted >= maxRowsPerTable
    ) {
      break
    }
  }

  return result
}

/**
 * Whether nothing still uses a stored value: no live conversation, and no existing log or live paused
 * run that owns it, references it, or uses a value built from it. The logs of `exceptRunIds` are not
 * counted, which answers whether the value can go together with them.
 */
export function unreferencedLargeValuePredicate(exceptRunIds: readonly string[] = []) {
  const counted = exceptRunIds.length > 0 ? sql`AND wel.execution_id NOT IN ${exceptRunIds}` : sql``
  const hasLog = (runId: SQL) => sql`EXISTS (
    SELECT 1
    FROM ${workflowExecutionLogs} AS wel
    WHERE wel.execution_id = ${runId} ${counted}
  )`
  return sql`
    NOT EXISTS (
      SELECT 1
      FROM ${memoryArtifact} AS memory_artifact
      INNER JOIN ${memory} AS conversation ON conversation.id = memory_artifact.memory_id
      WHERE memory_artifact.key = ${executionLargeValues.key}
        AND conversation.workspace_id = ${executionLargeValues.workspaceId}
        AND conversation.deleted_at IS NULL
    )
    AND
    NOT EXISTS (
      SELECT 1
      FROM ${executionLargeValueReferences} AS elvr
      WHERE elvr.key = ${executionLargeValues.key}
        AND (
          (
            elvr.source = 'execution_log'
            AND ${hasLog(sql`elvr.execution_id`)}
          )
          OR (
            elvr.source = 'paused_snapshot'
            AND EXISTS (
              SELECT 1
              FROM ${pausedExecutions} AS pe
              WHERE pe.execution_id = elvr.execution_id
                AND pe.status IN ${LIVE_PAUSED_REFERENCE_STATUSES}
            )
          )
        )
    )
    AND NOT ${hasLog(sql`${executionLargeValues.ownerExecutionId}`)}
    AND NOT EXISTS (
      SELECT 1
      FROM ${pausedExecutions} AS owner_pe
      WHERE owner_pe.execution_id = ${executionLargeValues.ownerExecutionId}
        AND owner_pe.status IN ${LIVE_PAUSED_REFERENCE_STATUSES}
    )
    AND NOT EXISTS (
      SELECT 1
      FROM ${executionLargeValueDependencies} AS dependency
      INNER JOIN ${executionLargeValues} AS parent_value
        ON parent_value.key = dependency.parent_key
       AND parent_value.deleted_at IS NULL
      WHERE dependency.workspace_id = ${executionLargeValues.workspaceId}
        AND dependency.child_key = ${executionLargeValues.key}
        AND (
          EXISTS (
            SELECT 1
            FROM ${memoryArtifact} AS parent_memory_artifact
            INNER JOIN ${memory} AS parent_conversation
              ON parent_conversation.id = parent_memory_artifact.memory_id
            WHERE parent_memory_artifact.key = parent_value.key
              AND parent_conversation.workspace_id = parent_value.workspace_id
              AND parent_conversation.deleted_at IS NULL
          )
          OR
          ${hasLog(sql`parent_value.owner_execution_id`)}
          OR EXISTS (
            SELECT 1
            FROM ${pausedExecutions} AS parent_owner_pe
            WHERE parent_owner_pe.execution_id = parent_value.owner_execution_id
              AND parent_owner_pe.status IN ${LIVE_PAUSED_REFERENCE_STATUSES}
          )
          OR EXISTS (
            SELECT 1
            FROM ${executionLargeValueReferences} AS parent_ref
            WHERE parent_ref.key = parent_value.key
              AND (
                (
                  parent_ref.source = 'execution_log'
                  AND ${hasLog(sql`parent_ref.execution_id`)}
                )
                OR (
                  parent_ref.source = 'paused_snapshot'
                  AND EXISTS (
                    SELECT 1
                    FROM ${pausedExecutions} AS parent_ref_pe
                    WHERE parent_ref_pe.execution_id = parent_ref.execution_id
                      AND parent_ref_pe.status IN ${LIVE_PAUSED_REFERENCE_STATUSES}
                  )
                )
              )
          )
        )
    )
  `
}

/**
 * Marks the values at `keys` that nothing outside `exceptRunIds` uses as deleted, before their objects
 * are, and returns the ones still in use. A value that is already marked, or has no record, is in
 * neither answer. `keys` must fit in one statement, and `exceptRunIds` must not be empty.
 *
 * The values those runs built from one at `keys` are marked with it. Otherwise another run could take
 * one of them up later, and keep a value whose parts are gone.
 */
export async function claimUnusedLargeValues(
  keys: readonly string[],
  exceptRunIds: readonly string[]
): Promise<Set<string>> {
  if (keys.length === 0) return new Set()
  const unmarked = and(
    sql`${executionLargeValues.key} IN (
      SELECT value.key
      FROM ${executionLargeValues} AS value
      WHERE value.key IN ${keys}
      UNION
      SELECT built.key
      FROM ${executionLargeValues} AS part
      INNER JOIN ${executionLargeValueDependencies} AS dependency
        ON dependency.workspace_id = part.workspace_id
       AND dependency.child_key = part.key
      INNER JOIN ${executionLargeValues} AS built ON built.key = dependency.parent_key
      WHERE part.key IN ${keys}
        AND (
          built.owner_execution_id IN ${exceptRunIds}
          OR EXISTS (
            SELECT 1
            FROM ${executionLargeValueReferences} AS ref
            WHERE ref.key = built.key
              AND ref.execution_id IN ${exceptRunIds}
          )
        )
    )`,
    isNull(executionLargeValues.deletedAt)
  )
  return db.transaction(async (tx) => {
    await tx
      .select({ key: executionLargeValues.key })
      .from(executionLargeValues)
      .where(unmarked)
      .orderBy(executionLargeValues.key)
      .for('update')
    /** A statement of its own, so that it sees every use recorded before the lock was granted. */
    await tx
      .update(executionLargeValues)
      .set({ deletedAt: new Date() })
      .where(and(unmarked, unreferencedLargeValuePredicate(exceptRunIds)))
    const used = await tx
      .select({ key: executionLargeValues.key })
      .from(executionLargeValues)
      .where(
        and(inArray(executionLargeValues.key, [...keys]), isNull(executionLargeValues.deletedAt))
      )
    return new Set(used.map(({ key }) => key))
  })
}
