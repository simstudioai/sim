import { dbFor } from '@sim/db'
import { userTableDefinitions, userTableRows } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { TTL_TIMESTAMP_VALIDATION } from '@sim/table-cells/ttl'
import { task } from '@trigger.dev/sdk'
import { type SQL, sql } from 'drizzle-orm'
import { asOrchestrationError } from '@/lib/core/orchestration/types'
import { getColumnId } from '@/lib/table/column-keys'
import { validatedTimestampSql } from '@/lib/table/column-types/timestamp-sql'
import { getDeleteSnapshotBatchSize, TABLE_LIMITS } from '@/lib/table/constants'
import { signalTableRowsChanged } from '@/lib/table/events'
import { assertRowDelete, TableLockedError } from '@/lib/table/mutation-locks'
import type { DbTransaction } from '@/lib/table/planner'
import type { DeletedTableRow } from '@/lib/table/rows/ordering'
import { tableInWorkspace } from '@/lib/table/rows/scope'
import { withLockedTable } from '@/lib/table/service'
import { fireTableTrigger } from '@/lib/table/trigger'
import type { RowData, TableSchema } from '@/lib/table/types'
import { workspaceNotRetired } from '@/lib/workspaces/retirement/state'

const logger = createLogger('CleanupTableRowTtl')
const cleanupDb = dbFor('cleanup')

const TTL_CLEANUP_MAX_BATCHES = 100

interface ExpiredTtlTableRef {
  [key: string]: unknown
  id: string
  workspaceId: string
}

interface DeletedTtlRows {
  deleted: number
  cursor: TtlCleanupCursor | null
  rows: DeletedTableRow[]
}

type DeletedTtlBatch =
  | { attempted: false; deleted: 0; cursor: null }
  | (DeletedTtlRows & {
      attempted: true
      tableName: string
      schema: TableSchema
    })

interface TtlCleanupCursor {
  createdAt: string
  id: string
}

interface TtlTableCleanupState {
  ref: ExpiredTtlTableRef
  after?: TtlCleanupCursor
  deleted: number
  complete: boolean
}

export interface TableRowTtlCleanupResult {
  batches: number
  deleted: number
  limitReached: boolean
}

/** Shares PostgreSQL's validated instant projection with Expiration comparisons. */
function expiredTtlPredicate(cell: SQL, nowUtc: string): SQL {
  return sql`${validatedTimestampSql(cell, TTL_TIMESTAMP_VALIDATION)} <= ${nowUtc}::timestamptz`
}

/**
 * The tables holding an expired row, up to one run's worth. Most hold none, so each table's rows are
 * read to the end: oldest first, which is about the order they were stored in, rather than through
 * an index that jumps between pages.
 */
async function listExpiredTtlTables(nowUtc: string): Promise<ExpiredTtlTableRef[]> {
  const rows = await cleanupDb.execute<ExpiredTtlTableRef>(sql`
    SELECT
      ${userTableDefinitions.id} AS id,
      ${userTableDefinitions.workspaceId} AS "workspaceId"
    FROM ${userTableDefinitions}
    WHERE ${userTableDefinitions.archivedAt} IS NULL
      AND ${userTableDefinitions.deleteLocked} = false
      AND ${workspaceNotRetired(userTableDefinitions.workspaceId)}
      AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          COALESCE(${userTableDefinitions.schema}->'columns', '[]'::jsonb)
        ) AS ttl_column(column_definition)
        WHERE ttl_column.column_definition->>'type' = 'ttl'
          AND (
            SELECT true
            FROM ${userTableRows} AS table_row
            WHERE table_row.table_id = ${userTableDefinitions.id}
              AND ${expiredTtlPredicate(
                sql`table_row.data->>COALESCE(
                ttl_column.column_definition->>'id',
                ttl_column.column_definition->>'name'
              )`,
                nowUtc
              )}
            ORDER BY table_row.created_at, table_row.id
            LIMIT 1
          )
      )
    ORDER BY
      md5(${userTableDefinitions.id} || ${nowUtc}::text),
      ${userTableDefinitions.id}
    LIMIT ${TTL_CLEANUP_MAX_BATCHES}
  `)
  return Array.isArray(rows) ? rows : []
}

function parseDeletedBatch(rows: unknown, batchSize: number): DeletedTtlRows {
  if (!Array.isArray(rows)) {
    throw new Error('Table row TTL cleanup did not return deleted rows')
  }
  const deletedRows = rows as Array<{
    id?: unknown
    data?: unknown
    createdAt?: unknown
    snapshotBytes?: unknown
  }>
  if (deletedRows.length > batchSize) {
    throw new Error('Table row TTL cleanup returned an invalid deleted count')
  }
  const parsed = deletedRows.map((row) => {
    if (typeof row.id !== 'string') {
      throw new Error('Table row TTL cleanup did not return a row cursor')
    }
    if (typeof row.createdAt !== 'string') {
      throw new Error('Table row TTL cleanup did not return a creation-time cursor')
    }
    const snapshotBytes = Number(row.snapshotBytes)
    if (!Number.isFinite(snapshotBytes) || snapshotBytes < 0) {
      throw new Error('Table row TTL cleanup did not return a valid snapshot size')
    }
    if (snapshotBytes > TABLE_LIMITS.DELETE_SNAPSHOT_BATCH_MAX_BYTES) {
      logger.warn('Deleting oversized legacy TTL row in an isolated snapshot batch', {
        rowId: row.id,
        snapshotBytes,
        maxBytes: TABLE_LIMITS.DELETE_SNAPSHOT_BATCH_MAX_BYTES,
      })
    }
    return {
      cursor: { createdAt: row.createdAt, id: row.id },
      row: { id: row.id, data: row.data as RowData },
    }
  })
  return {
    deleted: parsed.length,
    cursor: parsed[parsed.length - 1]?.cursor ?? null,
    rows: parsed.map(({ row }) => row),
  }
}

async function deleteExpiredTableRowBatch(
  trx: DbTransaction,
  tableId: string,
  workspaceId: string,
  columnKey: string,
  nowUtc: string,
  batchSize: number,
  after?: TtlCleanupCursor
): Promise<DeletedTtlRows> {
  const rows = await trx.execute<{
    id: string
    data: RowData
    createdAt: string
    snapshotBytes: number
  }>(sql`
    WITH locked_rows AS MATERIALIZED (
      SELECT table_row.id, table_row.created_at, octet_length(table_row.data::text) AS snapshot_bytes
      FROM ${userTableRows} AS table_row
      WHERE table_row.table_id = ${tableId}
        AND ${tableInWorkspace(tableId, workspaceId)}
        AND ${workspaceNotRetired(sql`${workspaceId}`)}
        ${
          after
            ? sql`AND (table_row.created_at, table_row.id) > (${after.createdAt}::timestamp, ${after.id})`
            : sql``
        }
        AND ${expiredTtlPredicate(sql`table_row.data->>${columnKey}`, nowUtc)}
      ORDER BY table_row.created_at, table_row.id
      LIMIT ${batchSize}
      FOR UPDATE OF table_row SKIP LOCKED
    ), ranked_rows AS (
      SELECT
        id,
        created_at,
        snapshot_bytes,
        row_number() OVER (ORDER BY created_at, id) AS snapshot_order,
        sum(snapshot_bytes) OVER (ORDER BY created_at, id) AS cumulative_snapshot_bytes
      FROM locked_rows
    ), candidates AS (
      SELECT id, snapshot_bytes
      FROM ranked_rows
      WHERE cumulative_snapshot_bytes <= ${TABLE_LIMITS.DELETE_SNAPSHOT_BATCH_MAX_BYTES}
         OR snapshot_order = 1
    ), deleted AS (
      DELETE FROM ${userTableRows} AS table_row
      USING candidates
      WHERE table_row.id = candidates.id
      RETURNING
        table_row.id,
        table_row.data,
        to_char(table_row.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS "createdAt",
        candidates.snapshot_bytes AS "snapshotBytes"
    )
    SELECT id, data, "createdAt", "snapshotBytes"
    FROM deleted
    ORDER BY "createdAt", id
  `)
  return parseDeletedBatch(rows, batchSize)
}

async function deleteExpiredRowsForTable(
  ref: ExpiredTtlTableRef,
  nowUtc: string,
  batchSize: number,
  after?: TtlCleanupCursor
): Promise<DeletedTtlBatch> {
  try {
    const batch = await withLockedTable(
      ref.id,
      async (table, trx): Promise<DeletedTtlBatch> => {
        try {
          assertRowDelete(table)
        } catch (error) {
          if (error instanceof TableLockedError) {
            return { attempted: false, deleted: 0, cursor: null }
          }
          throw error
        }

        const ttlColumn = table.schema.columns.find((column) => column.type === 'ttl')
        if (!ttlColumn) return { attempted: false, deleted: 0, cursor: null }

        const batch = await deleteExpiredTableRowBatch(
          trx,
          table.id,
          table.workspaceId,
          getColumnId(ttlColumn),
          nowUtc,
          batchSize,
          after
        )
        return {
          attempted: true,
          ...batch,
          tableName: table.name,
          schema: table.schema,
        } satisfies DeletedTtlBatch
      },
      { expectedWorkspaceId: ref.workspaceId }
    )
    if (batch.attempted && batch.rows.length > 0) {
      await fireTableTrigger(
        ref.id,
        ref.workspaceId,
        batch.tableName,
        'delete',
        batch.rows,
        null,
        batch.schema,
        'ttl-cleanup'
      )
    }
    return batch
  } catch (error) {
    if (asOrchestrationError(error)?.code === 'not_found') {
      return { attempted: false, deleted: 0, cursor: null }
    }
    throw error
  }
}

/** Deletes rows whose table TTL cell is at or before the current UTC instant. */
export async function runCleanupTableRowTtl(
  signal?: AbortSignal
): Promise<TableRowTtlCleanupResult> {
  if (signal?.aborted) return { batches: 0, deleted: 0, limitReached: false }

  const nowUtc = new Date(Date.now()).toISOString()
  const batchSize = getDeleteSnapshotBatchSize()
  const tableRefs = await listExpiredTtlTables(nowUtc)
  const tableStates: TtlTableCleanupState[] = tableRefs.map((ref) => ({
    ref,
    deleted: 0,
    complete: false,
  }))
  let deleted = 0
  let batches = 0
  let failedTables = 0

  try {
    while (
      batches < TTL_CLEANUP_MAX_BATCHES &&
      !signal?.aborted &&
      tableStates.some((state) => !state.complete)
    ) {
      for (const state of tableStates) {
        if (state.complete) continue
        if (batches === TTL_CLEANUP_MAX_BATCHES || signal?.aborted) break

        let batch: DeletedTtlBatch
        try {
          batch = await deleteExpiredRowsForTable(state.ref, nowUtc, batchSize, state.after)
        } catch (error) {
          batches++
          failedTables++
          state.complete = true
          logger.error('Table row TTL cleanup failed; skipping table for this run', {
            tableId: state.ref.id,
            workspaceId: state.ref.workspaceId,
            deleted: state.deleted,
            error,
          })
          continue
        }
        if (!batch.attempted) {
          state.complete = true
          continue
        }

        batches++
        deleted += batch.deleted
        state.deleted += batch.deleted
        state.after = batch.cursor ?? undefined
        if (batch.deleted === 0) state.complete = true
      }
    }
  } finally {
    for (const state of tableStates) {
      if (state.deleted > 0) signalTableRowsChanged(state.ref.id)
    }
  }

  const limitReached =
    batches === TTL_CLEANUP_MAX_BATCHES &&
    (tableStates.some((state) => !state.complete) || tableRefs.length === TTL_CLEANUP_MAX_BATCHES)
  logger.info('Table row TTL cleanup completed', { batches, deleted, failedTables, limitReached })
  return { batches, deleted, limitReached }
}

export const cleanupTableRowTtlTask = task({
  id: 'cleanup-table-row-ttl',
  maxDuration: 600,
  queue: { concurrencyLimit: 1 },
  run: () => runCleanupTableRowTtl(),
})
