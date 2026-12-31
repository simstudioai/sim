import { db } from '@sim/db'
import { createLogger } from '@sim/logger'
import { chunkArray } from '@sim/utils/helpers'
import { and, inArray, isNotNull, lt, type SQL, sql } from 'drizzle-orm'
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core'
import type { DbTransaction } from '@/lib/db/types'

const logger = createLogger('BatchDelete')

/**
 * Structural client surface the delete helpers need. Satisfied by the global
 * `db`, a `dbFor(...)` sub-pool client, and a transaction handle, so callers
 * pick which pool the deletes run on (cleanup jobs pass `dbFor('cleanup')`).
 */
export type BatchDeleteClient = Pick<typeof db, 'select' | 'delete' | 'transaction'>

export const DEFAULT_BATCH_SIZE = 2000
/** 50 × 2000 = 100K row cap per cleanup run; drains long-tail tenants in days, not weeks. */
export const DEFAULT_MAX_BATCHES_PER_TABLE = 50
/**
 * Split workspaceIds into this-sized groups before running SELECT/DELETE. Large
 * IN lists combined with `started_at < X` force Postgres to probe every
 * workspace range in the composite index, which blows the 90s statement timeout
 * at the scale of the full free tier.
 */
export const DEFAULT_WORKSPACE_CHUNK_SIZE = 50
/** Bounds FK cascade trigger queue (per-statement in-memory) and bind-parameter count. */
export const DEFAULT_DELETE_CHUNK_SIZE = 1000

export interface RowBudget {
  remaining: number
}

/** Charge selected roots before side effects, including rows that fail or are restored. */
export function consumeRowBudget(budget: RowBudget | undefined, count: number): void {
  if (!budget) return
  if (count > budget.remaining) throw new Error('Cleanup selection exceeded its row budget')
  budget.remaining -= count
}

export interface SelectByIdChunksOptions {
  budget?: RowBudget
  /** Cap on rows returned across all chunks. Defaults to a full per-table cleanup budget. */
  overallLimit?: number
  chunkSize?: number
}

/**
 * Run a SELECT query once per ID chunk and concatenate results up to
 * `overallLimit`. Each chunk's query is passed the remaining row budget so the
 * total never exceeds the cap. Use this when you need the selected row set
 * (e.g. to drive S3 or copilot-backend cleanup alongside the DB delete).
 *
 * Works for any large ID set — workspace IDs, workflow IDs, etc. Avoids
 * sending one massive `IN (...)` list that would blow Postgres's statement
 * timeout.
 */
export async function selectRowsByIdChunks<T>(
  ids: string[],
  query: (chunkIds: string[], chunkLimit: number) => Promise<T[]>,
  {
    overallLimit = DEFAULT_BATCH_SIZE * DEFAULT_MAX_BATCHES_PER_TABLE,
    chunkSize = DEFAULT_WORKSPACE_CHUNK_SIZE,
    budget,
  }: SelectByIdChunksOptions = {}
): Promise<T[]> {
  if (ids.length === 0) return []

  const rows: T[] = []
  for (const chunkIds of chunkArray(ids, chunkSize)) {
    if (rows.length >= overallLimit) break
    const remaining = Math.min(overallLimit - rows.length, budget?.remaining ?? overallLimit)
    if (remaining === 0) break
    const chunkRows = await query(chunkIds, remaining)
    consumeRowBudget(budget, chunkRows.length)
    rows.push(...chunkRows)
  }
  return rows
}

export interface TableCleanupResult {
  table: string
  deleted: number
  failed: number
}

export interface ChunkedBatchDeleteOptions<TRow extends { id: string }> {
  budget?: RowBudget
  tableDef: PgTable
  workspaceIds: string[]
  tableName: string
  /** SELECT eligible rows for one workspace chunk. The result must include `id`. */
  selectChunk: (chunkIds: string[], limit: number) => Promise<TRow[]>
  /** Runs between SELECT and DELETE; receives the just-selected rows. */
  onBatch?: (rows: TRow[]) => Promise<void>
  /**
   * Runs in the DELETE's own transaction, after it, with the selected rows it actually deleted,
   * so whatever it writes commits exactly when the rows go. A throw rolls the DELETE back and
   * fails the batch like a failed DELETE.
   */
  afterDelete?: (tx: DbTransaction, rows: TRow[]) => Promise<void>
  /**
   * Re-asserted on the DELETE alongside the id list. A soft-delete sweep whose `onBatch` does
   * real work before the DELETE should pass the same predicate it selected on: a row restored
   * in that window would otherwise be hard-deleted — taking the children a folder restore had
   * just brought back with it. Rows that no longer match are simply not deleted and are
   * counted as failed, so the next run re-evaluates them.
   *
   * Optional because a sweep with no `onBatch` closes a far smaller window; the hand-rolled
   * targets in `cleanup-soft-deletes.ts` re-check inside their own DELETE instead.
   */
  deleteFilter?: SQL
  batchSize?: number
  /** Max batches per workspace chunk. */
  maxBatches?: number
  /**
   * Hard cap on rows processed (deleted + failed) across all chunks per call.
   * Defaults to `DEFAULT_BATCH_SIZE * DEFAULT_MAX_BATCHES_PER_TABLE`. Cron
   * runs frequently enough to catch up the backlog over multiple invocations.
   */
  totalRowLimit?: number
  workspaceChunkSize?: number
  /** Client the DELETEs run on. Defaults to the global pool. */
  dbClient?: BatchDeleteClient
}

/**
 * Inner loop primitive for cleanup jobs.
 *
 * For each workspace chunk: SELECT a batch of eligible rows → run optional
 * `onBatch` hook (e.g. to delete S3 files) → DELETE those rows by ID. Repeats
 * until exhausted or `maxBatches` is hit, then moves to the next chunk. Stops
 * the whole call once `totalRowLimit` rows have been processed.
 *
 * Workspace IDs are chunked before the SELECT — see
 * `DEFAULT_WORKSPACE_CHUNK_SIZE` for why.
 */
export async function chunkedBatchDelete<TRow extends { id: string }>(
  options: ChunkedBatchDeleteOptions<TRow>
): Promise<TableCleanupResult> {
  const { workspaceIds, workspaceChunkSize, ...rest } = options
  return chunkedBatchDeleteByScope({
    ...rest,
    scopeIds: workspaceIds,
    scopeChunkSize: workspaceChunkSize,
  })
}

export interface ScopedChunkedBatchDeleteOptions<TRow extends { id: string }> extends Omit<
  ChunkedBatchDeleteOptions<TRow>,
  'workspaceIds' | 'workspaceChunkSize'
> {
  scopeIds: string[]
  scopeChunkSize?: number
}

/** Shares bounded deletion and side effects across explicit workspace and organization owners. */
export async function chunkedBatchDeleteByScope<TRow extends { id: string }>({
  tableDef,
  budget,
  scopeIds,
  tableName,
  selectChunk,
  onBatch,
  afterDelete,
  deleteFilter,
  batchSize = DEFAULT_BATCH_SIZE,
  maxBatches = DEFAULT_MAX_BATCHES_PER_TABLE,
  totalRowLimit = DEFAULT_BATCH_SIZE * DEFAULT_MAX_BATCHES_PER_TABLE,
  scopeChunkSize = DEFAULT_WORKSPACE_CHUNK_SIZE,
  dbClient = db,
}: ScopedChunkedBatchDeleteOptions<TRow>): Promise<TableCleanupResult> {
  const result: TableCleanupResult = { table: tableName, deleted: 0, failed: 0 }

  if (scopeIds.length === 0) {
    logger.info('Skipped — no resource owners in scope', { tableName })
    return result
  }

  const chunks = chunkArray(scopeIds, scopeChunkSize)
  let stoppedEarly = false
  let attempted = 0

  for (const [chunkIdx, chunkIds] of chunks.entries()) {
    if (attempted >= totalRowLimit || budget?.remaining === 0) {
      stoppedEarly = true
      break
    }

    let batchesProcessed = 0
    let hasMore = true

    while (hasMore && batchesProcessed < maxBatches && attempted < totalRowLimit) {
      let rows: TRow[] = []
      try {
        const remainingLimit = totalRowLimit - attempted
        const effectiveBatchSize = Math.min(
          batchSize,
          remainingLimit,
          budget?.remaining ?? batchSize
        )
        if (effectiveBatchSize <= 0) {
          hasMore = false
          break
        }

        rows = await selectChunk(chunkIds, effectiveBatchSize)

        if (rows.length === 0) {
          hasMore = false
          break
        }

        consumeRowBudget(budget, rows.length)
        attempted += rows.length
        if (onBatch) await onBatch(rows)

        const ids = rows.map((r) => r.id)
        const deleteRows = (client: Pick<typeof db, 'delete'>) =>
          client
            .delete(tableDef)
            .where(deleteFilter ? and(inArray(sql`id`, ids), deleteFilter) : inArray(sql`id`, ids))
            .returning({ id: sql<string>`id` })
        const deleted = afterDelete
          ? await dbClient.transaction(async (tx) => {
              const removed = await deleteRows(tx)
              const removedIds = new Set(removed.map((row) => row.id))
              await afterDelete(
                tx,
                rows.filter((row) => removedIds.has(row.id))
              )
              return removed
            })
          : await deleteRows(dbClient)

        result.deleted += deleted.length
        result.failed += rows.length - deleted.length
        hasMore = rows.length === effectiveBatchSize && attempted < totalRowLimit
        batchesProcessed++
      } catch (error) {
        if (budget) throw error
        // Count rows we tried to delete; SELECT-stage errors leave rows=[].
        result.failed += rows.length
        logger.error(
          `Batch failed (chunk ${chunkIdx + 1}/${chunks.length}, ${rows.length} rows):`,
          { tableName, error }
        )
        hasMore = false
      }
    }
  }

  logger.info(
    `Complete: ${result.deleted} deleted, ${result.failed} failed across ${chunks.length} chunks${stoppedEarly ? ' (row-limit reached, remaining chunks deferred to next run)' : ''}`,
    { tableName }
  )

  return result
}

export interface BatchDeleteOptions {
  budget?: RowBudget
  tableDef: PgTable
  workspaceIdCol: PgColumn
  timestampCol: PgColumn
  workspaceIds: string[]
  retentionDate: Date
  tableName: string
  /** When true, also requires `timestampCol IS NOT NULL` (soft-delete semantics). */
  requireTimestampNotNull?: boolean
  /**
   * Extra predicate ANDed into the row selection. Needed for tables shared by several
   * resource kinds (e.g. `folder`, which holds workflow/file/knowledge_base/table rows)
   * so a cleanup pass only ever removes the kind it owns.
   */
  additionalPredicate?: SQL
  /**
   * Runs on each selected batch before its DELETE, for side effects that must observe exactly
   * the rows about to be removed. Forwarded to `chunkedBatchDelete`; see `deleteFilter` there
   * for the restore-race window this opens.
   */
  onBatch?: (rows: { id: string }[]) => Promise<void>
  batchSize?: number
  maxBatches?: number
  workspaceChunkSize?: number
  /** Client the SELECTs and DELETEs run on. Defaults to the global pool. */
  dbClient?: BatchDeleteClient
}

/**
 * Convenience wrapper around `chunkedBatchDelete` for the common case: delete
 * rows where `workspaceId IN (...) AND timestamp < retentionDate`. Use this
 * when there's no per-row side effect (e.g. no S3 files to clean up alongside).
 */
export async function batchDeleteByWorkspaceAndTimestamp({
  tableDef,
  workspaceIdCol,
  timestampCol,
  workspaceIds,
  retentionDate,
  tableName,
  requireTimestampNotNull = false,
  additionalPredicate,
  dbClient = db,
  ...rest
}: BatchDeleteOptions): Promise<TableCleanupResult> {
  /**
   * Re-asserted on the DELETE, not just the SELECT. Every row here is soft-deleted and past
   * retention, so a restore committing between the two statements is exactly the case that must
   * not be hard-deleted — and for `folder` that would take the placement of the children the
   * restore had just brought back with it. Rebuilt rather than reused from `selectChunk` because
   * the id list already scopes the statement; only the eligibility half is re-checked.
   */
  const eligibility = [lt(timestampCol, retentionDate)]
  if (requireTimestampNotNull) eligibility.push(isNotNull(timestampCol))
  if (additionalPredicate) eligibility.push(additionalPredicate)

  return chunkedBatchDelete({
    tableDef,
    workspaceIds,
    tableName,
    dbClient,
    deleteFilter: and(...eligibility),
    selectChunk: (chunkIds, limit) => {
      return dbClient
        .select({ id: sql<string>`id` })
        .from(tableDef)
        .where(and(inArray(workspaceIdCol, chunkIds), ...eligibility))
        .limit(limit)
    },
    ...rest,
  })
}

/**
 * Delete by explicit ID list, chunked so each statement is its own transaction.
 * Partial progress survives chunk-level failures.
 */
export async function deleteRowsById(
  tableDef: PgTable,
  idCol: PgColumn,
  ids: string[],
  tableName: string,
  dbClient: BatchDeleteClient = db,
  chunkSize: number = DEFAULT_DELETE_CHUNK_SIZE
): Promise<TableCleanupResult> {
  const result: TableCleanupResult = { table: tableName, deleted: 0, failed: 0 }
  if (ids.length === 0) return result

  const chunks = chunkArray(ids, chunkSize)
  for (const [chunkIdx, chunkIds] of chunks.entries()) {
    try {
      const deleted = await dbClient
        .delete(tableDef)
        .where(inArray(idCol, chunkIds))
        .returning({ id: idCol })
      result.deleted += deleted.length
    } catch (error) {
      // Upper bound: Postgres rolls back the chunk on error, so actual deletes = 0,
      // but we can't tell which IDs in the chunk would have matched. The next cron
      // run picks up whatever's still expired, so this only inflates the metric.
      result.failed += chunkIds.length
      logger.error(
        `Delete chunk ${chunkIdx + 1}/${chunks.length} failed (up to ${chunkIds.length} rows):`,
        { tableName, error }
      )
    }
  }

  logger.info(
    `Deleted ${result.deleted} rows across ${chunks.length} chunk(s)${result.failed > 0 ? `, ${result.failed} failed` : ''}`,
    { tableName }
  )
  return result
}
