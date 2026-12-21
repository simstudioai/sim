/**
 * Row CRUD + query operations for the table service layer.
 *
 * Holds the row-write group (`insertRow`, `batchInsertRows`, `upsertRow`,
 * `updateRow`, `deleteRow`, the bulk/filter variants, `replaceTableRows`) and the
 * row-read group (`queryRows`, `getRowById`, `findRowMatches`). Mirrors the
 * `@/lib/table` service conventions: plain exported async functions, drizzle
 * inline, no repository pattern.
 *
 * Re-exported through the `@/lib/table` barrel.
 */

import { db } from '@sim/db'
import { userTableRows } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { chunkArray } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { escapeLikePattern } from '@sim/utils/string'
import { and, asc, count, eq, getTableColumns, inArray, isNull, type SQL, sql } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  assertRowCapacity,
  getMaxRowsPerTable,
  notifyTableRowUsage,
  TableRowLimitError,
  wouldExceedRowLimit,
} from '@/lib/table/billing'
import { getColumnId } from '@/lib/table/column-keys'
import { columnTypeOf } from '@/lib/table/column-types'
import { getMaxPageBytes, TABLE_LIMITS, USER_TABLE_ROWS_SQL_NAME } from '@/lib/table/constants'
import { TableQueryValidationError } from '@/lib/table/errors'
import {
  assertRowDelete,
  assertRowInsert,
  assertRowUpdate,
  patchColumnIds,
} from '@/lib/table/mutation-locks'
import { nKeysBetween } from '@/lib/table/order-key'
import {
  type DbExecutor,
  type DbTransaction,
  withReadGuards,
  withSeqscanOff,
} from '@/lib/table/planner'
import { readCurrentRowCount } from '@/lib/table/row-changes'
import { encodeCursor } from '@/lib/table/rows/cursor'
import { TableRowNotFoundError } from '@/lib/table/rows/errors'
import {
  applyExecutionsPatch,
  deriveExecClearsForDataPatch,
  loadExecutionsByRow,
  loadExecutionsForRow,
  tableMayHaveRunState,
  writeExecutionsPatch,
  writeExecutionsPatches,
} from '@/lib/table/rows/executions'
import {
  dropDeletedColumns,
  lockLiveTableSchema,
  refitRowToSchema,
} from '@/lib/table/rows/live-schema'
import {
  type DeletedTableRow,
  deleteOrderedRow,
  deleteOrderedRowsByIds,
  deleteOrderedRowsByIdsWithTx,
  insertOrderedRow,
  nextRowPosition,
  resolveBatchInsertOrderKeys,
  resolveInsertOrderKey,
  selectRowDataPage,
  selectRowIdPage,
} from '@/lib/table/rows/ordering'
import { pendingDeleteMask } from '@/lib/table/rows/pending-delete-mask'
import { tableInWorkspace } from '@/lib/table/rows/scope'
import {
  mutateTableRowsWithSecretProvenance,
  type TableRowProvenanceReader,
} from '@/lib/table/rows/secret-provenance'
import { lockUniqueColumns, lockUniqueValues } from '@/lib/table/rows/unique-locks'
import {
  buildFilterClause,
  buildPredicateClause,
  buildSortClause,
  uniqueValuePredicate,
} from '@/lib/table/sql'
import { fireTableTrigger } from '@/lib/table/trigger'
import { scaledStatementTimeoutMs, setTableTxTimeouts } from '@/lib/table/tx'
import type {
  BatchInsertData,
  BatchUpdateByIdData,
  BulkDeleteByIdsData,
  BulkDeleteByIdsResult,
  BulkDeleteData,
  BulkOperationResult,
  BulkUpdateData,
  ColumnDefinition,
  Filter,
  InsertRowData,
  QueryOptions,
  QueryResult,
  ReplaceRowsData,
  ReplaceRowsResult,
  RowData,
  RowExecutionMetadata,
  RowExecutions,
  Sort,
  TableDefinition,
  TableRow,
  TableRowsCursor,
  TableSchema,
  UpdateRowData,
  UpsertResult,
  UpsertRowData,
} from '@/lib/table/types'
import {
  cellOf,
  checkBatchUniqueConstraintsDb,
  checkUniqueConstraintsDb,
  coerceRowToSchema,
  coerceRowValues,
  findBatchUpdateUniqueConflict,
  getUniqueColumns,
  type UncoercibleValuePolicy,
  uniqueColumnsInPatch,
  uniqueValueKey,
  validateRowSize,
} from '@/lib/table/validation'
import { cancelWorkflowGroupRuns, runWorkflowColumn } from '@/lib/table/workflow-columns'

const logger = createLogger('TableRowsService')

async function dispatchDeleteTriggers(
  table: TableDefinition,
  deletedRows: DeletedTableRow[],
  requestId: string
): Promise<void> {
  if (deletedRows.length === 0) return
  await fireTableTrigger(
    table.id,
    table.workspaceId,
    table.name,
    'delete',
    deletedRows,
    null,
    table.schema,
    requestId
  )
}

/**
 * Inserts a single row into a table.
 *
 * @param data - Row insertion data
 * @param table - Table definition (to avoid re-fetching)
 * @param requestId - Request ID for logging
 * @returns Inserted row
 * @throws Error if validation fails or capacity exceeded
 */
export interface RowWriteOptions {
  readProvenance?: TableRowProvenanceReader
  /**
   * What this write does with a value its column's type cannot coerce. Defaults
   * to `null` — the cell is blanked and the write succeeds, which is what every
   * first-party surface (the workspace grid, `/api/table`, `/api/v1`, the
   * Copilot table tools, the executor's Table block) has always done. The
   * `/api/v2` surface opts into `reject`. See {@link UncoercibleValuePolicy}.
   */
  uncoercibleValues?: UncoercibleValuePolicy
}

export async function insertRow(
  data: InsertRowData,
  table: TableDefinition,
  requestId: string,
  options: RowWriteOptions = {}
): Promise<TableRow> {
  const insertProof = assertRowInsert(table)

  // Validate row size
  const sizeValidation = validateRowSize(data.data)
  if (!sizeValidation.valid) {
    throw new OrchestrationError('validation', sizeValidation.errors.join(', '))
  }

  // Validate against schema
  const raw = { ...data.data }
  const schemaValidation = coerceRowToSchema(data.data, table.schema, options.uncoercibleValues)
  if (!schemaValidation.valid) {
    throw new OrchestrationError(
      'validation',
      `Schema validation failed: ${schemaValidation.errors.join(', ')}`
    )
  }

  // Best-effort capacity check against the workspace's current plan limit.
  const rowLimit = await assertRowCapacity({
    workspaceId: table.workspaceId,
    currentRowCount: table.rowCount,
    addedRows: 1,
  })

  const rowId = `row_${generateId().replace(/-/g, '')}`
  const now = new Date()
  let written = table

  const row = await insertOrderedRow({
    tableId: data.tableId,
    workspaceId: data.workspaceId,
    data: data.data,
    rowId,
    position: data.position,
    afterRowId: data.afterRowId,
    beforeRowId: data.beforeRowId,
    createdBy: data.userId,
    now,
    secretProvenance: data.secretProvenance,
    proof: insertProof,
    readProvenance: options.readProvenance,
    validate: async (trx) => {
      const live = await lockLiveTableSchema(trx, table, {})
      written = live
      if (live !== table) {
        const refit = refitRowToSchema(
          data.data,
          raw,
          table.schema,
          live.schema,
          options.uncoercibleValues
        )
        if (!refit.valid) {
          throw new OrchestrationError(
            'validation',
            `Schema validation failed: ${refit.errors.join(', ')}`
          )
        }
      }
      if (getUniqueColumns(live.schema).length === 0) return
      await lockUniqueValues(trx, live, [data.data])
      const uniqueValidation = await checkUniqueConstraintsDb(
        data.tableId,
        data.data,
        live.schema,
        undefined,
        trx
      )
      if (!uniqueValidation.valid) {
        throw new OrchestrationError('validation', uniqueValidation.errors.join(', '))
      }
    },
  })

  notifyTableRowUsage({
    workspaceId: table.workspaceId,
    currentRowCount: table.rowCount,
    addedRows: 1,
    limit: rowLimit,
  })

  logger.info(`Inserted row ${rowId} into table ${data.tableId}`, { requestId })

  const insertedRow: TableRow = {
    id: row.id,
    data: row.data as RowData,
    executions: {},
    position: row.position,
    orderKey: row.orderKey ?? undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }

  void fireTableTrigger(
    data.tableId,
    table.workspaceId,
    table.name,
    'insert',
    [insertedRow],
    null,
    written.schema,
    requestId
  )
  void runWorkflowColumn({
    tableId: table.id,
    workspaceId: table.workspaceId,
    rowIds: [insertedRow.id],
    mode: 'new',
    isManualRun: false,
    requestId,
    triggeredByUserId: data.userId,
    capabilityGovernedUserId: data.capabilityGovernedUserId,
    capabilityGovernedHoldsGrants: data.capabilityGovernedHoldsGrants,
  }).catch((err) => logger.error('auto-dispatch (insertRow) failed:', err, { requestId }))

  return insertedRow
}

/**
 * Inserts multiple rows into a table.
 *
 * @param data - Batch insertion data
 * @param table - Table definition
 * @param requestId - Request ID for logging
 * @returns Array of inserted rows
 * @throws Error if validation fails or capacity exceeded
 */
export async function batchInsertRows(
  data: BatchInsertData,
  table: TableDefinition,
  requestId: string,
  options: RowWriteOptions = {}
): Promise<TableRow[]> {
  // Best-effort capacity check against the workspace's current plan limit. Import
  // paths call `batchInsertRowsWithTx` directly and gate capacity up front instead.
  const rowLimit = await assertRowCapacity({
    workspaceId: table.workspaceId,
    currentRowCount: table.rowCount,
    addedRows: data.rows.length,
  })

  const { rows, table: written } = await db.transaction((trx) =>
    batchInsertRowsWithTx(trx, data, table, requestId, { ...options, lockSchema: true })
  )
  notifyTableRowUsage({
    workspaceId: table.workspaceId,
    currentRowCount: table.rowCount,
    addedRows: rows.length,
    limit: rowLimit,
  })
  dispatchAfterBatchInsert(
    written,
    rows,
    requestId,
    data.userId,
    data.capabilityGovernedUserId,
    data.capabilityGovernedHoldsGrants
  )
  return rows
}

/** Options for the transaction-bound whole-row writers. */
export interface TxRowWriteOptions extends RowWriteOptions {
  /**
   * Opens the transaction with the table's schema guard (see `live-schema.ts`) and validates
   * against the live schema it reads. Callers that already read `table` under the schema lock in
   * this transaction (imports, `withLockedTable`) leave it off.
   */
  lockSchema?: boolean
}

export interface BatchInsertOptions extends TxRowWriteOptions {
  /**
   * The caller already holds `lockUniqueColumns` for the table in this transaction (bulk imports),
   * so the batch takes no per-value locks of its own.
   */
  uniqueColumnsLocked?: boolean
}

/**
 * Rows one insert statement writes: each row binds nine parameters, and Postgres accepts at most
 * 65,535 in one statement, so a batch larger than this (workspace source writes up to 10,000
 * rows in one transaction) is inserted in several statements.
 */
const INSERT_CHUNK_ROWS = 1_000

/**
 * Transaction-bound variant of `batchInsertRows`. Validates rows and unique
 * constraints, then performs INSERTs inside the provided transaction. Caller
 * is responsible for opening the transaction. Use when row inserts must be
 * atomic with other writes (e.g., schema mutations) on the same tx. Returns the inserted rows and
 * the definition they were validated against, for the caller's post-commit dispatch.
 *
 * Capacity is NOT checked here (it would mean a billing-pool read inside the tx).
 * Callers gate it before opening the tx — see `batchInsertRows` and the import paths.
 *
 * Takes the rows' unique-value locks (see `unique-locks.ts`) before the unique check unless the
 * caller passes `uniqueColumnsLocked`. Validates against `table` unless it passes `lockSchema`, so a caller that
 * does not reads `table` under the table's schema lock in this transaction.
 */
export async function batchInsertRowsWithTx(
  trx: DbTransaction,
  data: BatchInsertData,
  snapshot: TableDefinition,
  requestId: string,
  options: BatchInsertOptions = {}
): Promise<{ rows: TableRow[]; table: TableDefinition }> {
  assertRowInsert(snapshot)
  const timeouts = { statementMs: 60_000 }
  const table = options.lockSchema ? await lockLiveTableSchema(trx, snapshot, timeouts) : snapshot
  if (table !== snapshot) dropDeletedColumns(data.rows, snapshot.schema, table.schema)

  for (let i = 0; i < data.rows.length; i++) {
    const row = data.rows[i]

    const sizeValidation = validateRowSize(row)
    if (!sizeValidation.valid) {
      throw new OrchestrationError(
        'validation',
        `Row ${i + 1}: ${sizeValidation.errors.join(', ')}`
      )
    }

    const schemaValidation = coerceRowToSchema(row, table.schema, options.uncoercibleValues)
    if (!schemaValidation.valid) {
      throw new OrchestrationError(
        'validation',
        `Row ${i + 1}: ${schemaValidation.errors.join(', ')}`
      )
    }
  }

  const uniqueColumns = getUniqueColumns(table.schema)
  if (uniqueColumns.length > 0) {
    if (!options.uniqueColumnsLocked) await lockUniqueValues(trx, table, data.rows)
    const uniqueResult = await checkBatchUniqueConstraintsDb(
      data.tableId,
      data.rows,
      table.schema,
      trx
    )
    if (!uniqueResult.valid) {
      const errorMessages = uniqueResult.errors
        .map((e) => `Row ${e.row + 1}: ${e.errors.join(', ')}`)
        .join('; ')
      throw new OrchestrationError('validation', errorMessages)
    }
  }

  const now = new Date()

  if (!options.lockSchema) await setTableTxTimeouts(trx, timeouts)

  const buildRow = (rowData: RowData, position: number, orderKey: string) => ({
    id: `row_${generateId().replace(/-/g, '')}`,
    tableId: data.tableId,
    workspaceId: data.workspaceId,
    data: rowData,
    position,
    orderKey,
    createdAt: now,
    updatedAt: now,
    ...(data.userId ? { createdBy: data.userId } : {}),
  })

  // Undo restore passes exact saved keys; otherwise append after the current max.
  const orderKeys =
    data.orderKeys && data.orderKeys.length > 0
      ? data.orderKeys
      : await resolveBatchInsertOrderKeys(trx, data.tableId, data.rows.length)
  // order_key is authoritative — best-effort append positions, no shift.
  const start = await nextRowPosition(trx, data.tableId)
  const positions = Array.from({ length: data.rows.length }, (_, i) => start + i)
  const rowsToInsert = data.rows.map((rowData, i) => buildRow(rowData, positions[i], orderKeys[i]))
  const insertedRows = await mutateTableRowsWithSecretProvenance(trx, {
    rows: rowsToInsert.map((row, index) => ({
      rowId: row.id,
      provenance: data.secretProvenance?.[index],
    })),
    rowState: 'new',
    mode: 'replace',
    mutate: async () => {
      const rows: (typeof userTableRows.$inferSelect)[] = []
      for (const chunk of chunkArray(rowsToInsert, INSERT_CHUNK_ROWS)) {
        rows.push(...(await trx.insert(userTableRows).values(chunk).returning()))
      }
      return { value: rows, affectedRowIds: rows.map((row) => row.id) }
    },
  })

  logger.info(`Batch inserted ${data.rows.length} rows into table ${data.tableId}`, { requestId })

  const result: TableRow[] = insertedRows.map((r) => ({
    id: r.id,
    data: r.data as RowData,
    executions: {},
    position: r.position,
    orderKey: r.orderKey ?? undefined,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }))

  await options.readProvenance?.capture(trx, result)
  return { rows: result, table }
}

/**
 * Side-effect dispatch for an insert batch. Caller fires this AFTER the
 * surrounding transaction commits — `fireTableTrigger` and `runWorkflowColumn`
 * both read through the global db connection, so firing inside the tx can see
 * no rows and no-op.
 */
export function dispatchAfterBatchInsert(
  table: TableDefinition,
  result: TableRow[],
  requestId: string,
  actorUserId: string | null | undefined,
  /** The gate's subject for the auto-fire pass; see {@link InsertRowData.capabilityGovernedUserId}. */
  capabilityGovernedUserId: string | null,
  /** Whether that person's access grants count: their own write, never a stand-in's. */
  capabilityGovernedHoldsGrants: boolean
): void {
  void fireTableTrigger(
    table.id,
    table.workspaceId,
    table.name,
    'insert',
    result,
    null,
    table.schema,
    requestId
  )
  // Scope to the newly-inserted row ids so the dispatcher doesn't walk every
  // row in the table. After the sidecar migration, all existing rows have
  // zero entries → `mode:'new'`'s `NOT EXISTS` filter would otherwise include
  // them, dispatching workflows on every row in a populated table.
  void runWorkflowColumn({
    tableId: table.id,
    workspaceId: table.workspaceId,
    rowIds: result.map((r) => r.id),
    mode: 'new',
    isManualRun: false,
    requestId,
    triggeredByUserId: actorUserId,
    capabilityGovernedUserId,
    capabilityGovernedHoldsGrants,
  }).catch((err) => logger.error('auto-dispatch (batchInsertRows) failed:', err, { requestId }))
}

/**
 * Replaces all rows in a table with a new set of rows. Deletes existing rows
 * and inserts the provided rows inside a single transaction so the table is
 * never observed in an empty intermediate state by other readers.
 *
 * Validates each row against the schema, enforces unique constraints within the
 * new rows (existing rows are deleted, so DB-side checks are unnecessary), and
 * enforces the workspace's current plan row limit before the replace executes.
 *
 * @param data - Replace data (rows to install)
 * @param table - Table definition
 * @param requestId - Request ID for logging
 * @returns Count of rows deleted and inserted
 * @throws Error if validation fails or capacity exceeded
 */
export async function replaceTableRows(
  data: ReplaceRowsData,
  table: TableDefinition,
  requestId: string,
  options: RowWriteOptions = {}
): Promise<ReplaceRowsResult> {
  // All existing rows are deleted, so the footprint is just the new set. Checked
  // before the tx opens — never inside it (the plan lookup is a separate pool read).
  const rowLimit = await assertRowCapacity({
    workspaceId: table.workspaceId,
    currentRowCount: 0,
    addedRows: data.rows.length,
  })
  const result = await db.transaction((trx) =>
    replaceTableRowsWithTx(trx, data, table, requestId, { ...options, lockSchema: true })
  )
  notifyTableRowUsage({
    workspaceId: table.workspaceId,
    currentRowCount: 0,
    addedRows: result.insertedCount,
    limit: rowLimit,
  })
  return result
}

/**
 * Transaction-bound variant of `replaceTableRows`. Caller opens the transaction.
 * Use when the replace must be atomic with other writes (e.g., schema mutations).
 *
 * Capacity is NOT checked here (it would mean a billing-pool read inside the tx).
 * Callers gate it before opening the tx — see `replaceTableRows` and `importReplaceRows`.
 *
 * Takes the table's unique lock exclusively, which also serializes concurrent replaces. Validates
 * against `table` unless it passes `lockSchema`, so a caller that does not reads `table` under the
 * table's schema lock in this transaction.
 */
export async function replaceTableRowsWithTx(
  trx: DbTransaction,
  data: ReplaceRowsData,
  snapshot: TableDefinition,
  requestId: string,
  options: TxRowWriteOptions = {}
): Promise<ReplaceRowsResult> {
  assertRowDelete(snapshot)
  assertRowInsert(snapshot)

  const totalRowWork = Math.max(0, snapshot.rowCount ?? 0) + data.rows.length
  const statementMs = scaledStatementTimeoutMs(totalRowWork, {
    baseMs: 120_000,
    perRowMs: 3,
  })
  const table = options.lockSchema
    ? await lockLiveTableSchema(trx, snapshot, { statementMs })
    : snapshot
  if (table !== snapshot) dropDeletedColumns(data.rows, snapshot.schema, table.schema)

  if (data.tableId !== table.id) {
    throw new Error(`Table ID mismatch: ${data.tableId} vs ${table.id}`)
  }
  if (data.workspaceId !== table.workspaceId) {
    throw new Error(`Workspace ID mismatch: ${data.workspaceId} does not own table ${data.tableId}`)
  }

  for (let i = 0; i < data.rows.length; i++) {
    const row = data.rows[i]

    const sizeValidation = validateRowSize(row)
    if (!sizeValidation.valid) {
      throw new OrchestrationError(
        'validation',
        `Row ${i + 1}: ${sizeValidation.errors.join(', ')}`
      )
    }

    const schemaValidation = coerceRowToSchema(row, table.schema, options.uncoercibleValues)
    if (!schemaValidation.valid) {
      throw new OrchestrationError(
        'validation',
        `Row ${i + 1}: ${schemaValidation.errors.join(', ')}`
      )
    }
  }

  const uniqueColumns = getUniqueColumns(table.schema)
  if (uniqueColumns.length > 0 && data.rows.length > 0) {
    const seen = new Map<string, Map<string, number>>()
    for (const col of uniqueColumns) {
      seen.set(getColumnId(col), new Map())
    }
    for (let i = 0; i < data.rows.length; i++) {
      const row = data.rows[i]
      for (const col of uniqueColumns) {
        // Coerced rows are keyed by column id, not display name — reading
        // `row[col.name]` silently misses renamed columns and lets dupes through.
        const colId = getColumnId(col)
        const value = cellOf(row, colId)
        if (value === null || value === undefined) continue
        const normalized = uniqueValueKey(value, col)
        const map = seen.get(colId)!
        if (map.has(normalized)) {
          throw new OrchestrationError(
            'validation',
            `Row ${i + 1}: Column "${col.name}" must be unique. Value "${String(value)}" duplicates row ${map.get(normalized)! + 1} in batch`
          )
        }
        map.set(normalized, i)
      }
    }
  }

  const now = new Date()

  if (!options.lockSchema) await setTableTxTimeouts(trx, { statementMs })

  // Every current row is about to go, so any concurrent write of a unique value conflicts with the
  // replacement set: hold the unique columns exclusively. The lock is taken even without unique
  // columns, which also serializes concurrent replaces: otherwise the second's DELETE would not see
  // the first's rows, and the table would end up with both row sets. A plain insert that commits
  // during a replace survives it, the outcome of running right after it.
  await lockUniqueColumns(trx, table)

  const deleteCountRows = await trx.execute<{ count: number | string }>(sql`
    WITH deleted AS (
      DELETE FROM ${userTableRows}
      WHERE ${and(
        eq(userTableRows.tableId, data.tableId),
        tableInWorkspace(data.tableId, data.workspaceId)
      )}
      RETURNING 1
    )
    SELECT count(*)::integer AS count FROM deleted
  `)
  const [deleteCountRow] = Array.isArray(deleteCountRows) ? deleteCountRows : []
  if (!deleteCountRow) throw new Error('Table row replacement did not return a deleted count')
  const deletedCount = Number(deleteCountRow.count)
  if (!Number.isSafeInteger(deletedCount) || deletedCount < 0) {
    throw new Error('Table row replacement returned an invalid deleted count')
  }

  let insertedCount = 0
  if (data.rows.length > 0) {
    // All prior rows were just deleted — assign a fresh contiguous key run.
    const orderKeys = nKeysBetween(null, null, data.rows.length)
    const rowsToInsert = data.rows.map((rowData, i) => ({
      id: `row_${generateId().replace(/-/g, '')}`,
      tableId: data.tableId,
      workspaceId: data.workspaceId,
      data: rowData,
      position: i,
      orderKey: orderKeys[i],
      createdAt: now,
      updatedAt: now,
      ...(data.userId ? { createdBy: data.userId } : {}),
    }))

    insertedCount = await mutateTableRowsWithSecretProvenance(trx, {
      rows: rowsToInsert.map((row, index) => ({
        rowId: row.id,
        provenance: data.secretProvenance?.[index],
      })),
      rowState: 'new',
      mode: 'replace',
      mutate: async () => {
        const insertedRowIds: string[] = []
        const batchSize = TABLE_LIMITS.MAX_BATCH_INSERT_SIZE
        for (let i = 0; i < rowsToInsert.length; i += batchSize) {
          const chunk = rowsToInsert.slice(i, i + batchSize)
          const inserted = await trx.insert(userTableRows).values(chunk).returning({
            id: userTableRows.id,
          })
          insertedRowIds.push(...inserted.map((row) => row.id))
        }
        return { value: insertedRowIds.length, affectedRowIds: insertedRowIds }
      },
    })
  }

  logger.info(
    `Replaced rows in table ${data.tableId}: deleted ${deletedCount}, inserted ${insertedCount}`,
    { requestId }
  )

  return { deletedCount, insertedCount }
}

/**
 * The single unique column an upsert matches on, resolved from `conflictTarget` — an id
 * (first-party) or a name (legacy/internal) — or, without one, the table's only unique column.
 */
function resolveUpsertTarget(
  schema: TableSchema,
  conflictTarget: string | undefined
): ColumnDefinition {
  const uniqueColumns = getUniqueColumns(schema)

  if (uniqueColumns.length === 0) {
    throw new OrchestrationError(
      'validation',
      'Upsert requires at least one unique column in the schema. Please add a unique constraint to a column or use insert instead.'
    )
  }

  if (conflictTarget) {
    const col = uniqueColumns.find(
      (c) => getColumnId(c) === conflictTarget || c.name === conflictTarget
    )
    if (!col) {
      /**
       * Name the column the way the caller does. A name-keyed surface resolves
       * `conflictTarget` to its storage id before this call, so echoing the
       * argument verbatim answers a request naming `email` with a `col_…` id
       * the caller has never seen and cannot map back. Same rule as the
       * missing-value branch in {@link upsertConflictProbe}.
       */
      const requested =
        schema.columns.find((c) => getColumnId(c) === conflictTarget)?.name ?? conflictTarget
      throw new OrchestrationError(
        'validation',
        `Column "${requested}" is not a unique column. Available unique columns: ${uniqueColumns.map((c) => c.name).join(', ')}`
      )
    }
    return col
  }
  if (uniqueColumns.length === 1) return uniqueColumns[0]
  throw new OrchestrationError(
    'validation',
    `Table has multiple unique columns (${uniqueColumns.map((c) => c.name).join(', ')}). Specify a conflict column to indicate which one to match on.`
  )
}

/**
 * The upsert's conflict probe: the coerced row's `target` value, matched through the same
 * {@link uniqueValuePredicate} as the unique check, so "find the row to update" and "is this value
 * unique" agree. Read after coercion so the probe matches the persisted type (a coerced `"123"`
 * matches a stored `123`).
 */
function upsertConflictProbe(target: ColumnDefinition, row: RowData): SQL {
  const targetValue = cellOf(row, getColumnId(target))
  if (targetValue === undefined || targetValue === null) {
    // Surface the display name, not the internal id — v1 callers pass a name.
    throw new OrchestrationError(
      'validation',
      `Upsert requires a value for the conflict target column "${target.name}"`
    )
  }
  return uniqueValuePredicate(USER_TABLE_ROWS_SQL_NAME, getColumnId(target), targetValue, target)
}

/**
 * Upserts a row: updates an existing row if a match is found on the conflict target
 * column, otherwise inserts a new row.
 *
 * Uses a single unique column for matching (not OR across all unique columns) to avoid
 * ambiguous matches when multiple unique columns exist. Capacity is checked best-effort
 * against the current plan limit on the insert path. On the insert path we acquire the
 * per-table advisory lock and re-check for an existing match before inserting, so a
 * concurrent upsert racing on the same conflict target cannot produce a duplicate row.
 *
 * @param data - Upsert data including optional conflictTarget
 * @param table - Table definition
 * @param requestId - Request ID for logging
 * @returns The upserted row and whether it was an insert or update
 * @throws Error if no unique columns, ambiguous conflict target, or capacity exceeded
 */
export async function upsertRow(
  data: UpsertRowData,
  table: TableDefinition,
  requestId: string,
  options: RowWriteOptions = {}
): Promise<UpsertResult> {
  const target = resolveUpsertTarget(table.schema, data.conflictTarget)

  // Validate row data
  const sizeValidation = validateRowSize(data.data)
  if (!sizeValidation.valid) {
    throw new OrchestrationError('validation', sizeValidation.errors.join(', '))
  }

  const raw = { ...data.data }
  const schemaValidation = coerceRowToSchema(data.data, table.schema, options.uncoercibleValues)
  if (!schemaValidation.valid) {
    throw new OrchestrationError(
      'validation',
      `Schema validation failed: ${schemaValidation.errors.join(', ')}`
    )
  }

  const snapshotMatchFilter = upsertConflictProbe(target, data.data)

  // Resolve the plan limit BEFORE the tx (the lookup is a separate pool read; doing
  // it inside the tx would hold a connection + the value lock during it). The
  // insert branch enforces it; the update path doesn't add a row, so it's exempt.
  const rowLimit = await getMaxRowsPerTable(table.workspaceId)

  let written = table
  const result = await db.transaction(async (trx) => {
    const live = await lockLiveTableSchema(trx, table, {})
    written = live
    // The conflict lookups below match on `data->>key` — unestimatable, and an
    // insert-path upsert (no existing match) can't exit early, so the planner
    // would seq-scan the whole shared relation. See withSeqscanOff.
    await trx.execute(sql`SET LOCAL enable_seqscan = off`)
    let matchFilter = snapshotMatchFilter
    if (live !== table) {
      const refit = refitRowToSchema(
        data.data,
        raw,
        table.schema,
        live.schema,
        options.uncoercibleValues
      )
      if (!refit.valid) {
        throw new OrchestrationError(
          'validation',
          `Schema validation failed: ${refit.errors.join(', ')}`
        )
      }
      matchFilter = upsertConflictProbe(
        resolveUpsertTarget(live.schema, data.conflictTarget),
        data.data
      )
    }
    // Holds every unique value this row writes, the conflict target included, before the lookup
    // and the unique check below: concurrent upserts and inserts of the same value serialize here,
    // so the lookup already sees a racing upsert's committed row.
    await lockUniqueValues(trx, live, [data.data])

    // Find existing row by single conflict target column
    const [existingRow] = await trx
      .select()
      .from(userTableRows)
      .where(
        and(
          eq(userTableRows.tableId, data.tableId),
          tableInWorkspace(data.tableId, data.workspaceId),
          matchFilter
        )
      )
      .limit(1)

    // Check uniqueness on ALL unique columns (not just the conflict target)
    const uniqueValidation = await checkUniqueConstraintsDb(
      data.tableId,
      data.data,
      live.schema,
      existingRow?.id, // exclude the matched row on updates
      trx
    )
    if (!uniqueValidation.valid) {
      throw new OrchestrationError(
        'validation',
        `Unique constraint violation: ${uniqueValidation.errors.join(', ')}`
      )
    }

    const now = new Date()

    const matchedRowId = existingRow?.id
    const previousData = existingRow?.data as RowData | undefined

    if (matchedRowId) {
      assertRowUpdate(table, patchColumnIds(data.data))
      const updatedRow = await mutateTableRowsWithSecretProvenance(trx, {
        rows: [{ rowId: matchedRowId, provenance: data.secretProvenance }],
        rowState: 'existing',
        mode: 'replace',
        mutate: async () => {
          const [row] = await trx
            .update(userTableRows)
            .set(rowContentUpdate(sql`${JSON.stringify(data.data)}::jsonb`, now))
            .where(
              and(
                eq(userTableRows.id, matchedRowId),
                eq(userTableRows.tableId, data.tableId),
                tableInWorkspace(data.tableId, data.workspaceId)
              )
            )
            .returning()
          if (!row) return { value: undefined, affectedRowIds: [] }
          return { value: row, affectedRowIds: [row.id] }
        },
      })
      if (!updatedRow) throw new Error('Matched table row no longer exists')
      await options.readProvenance?.capture(trx, [updatedRow])

      // No executions sidecar: no upsert surface puts one on the wire, and
      // loading it here would hold the write transaction open for a result that
      // is discarded. See `getRowSummaryById` for the same reasoning on reads.
      return {
        row: {
          id: updatedRow.id,
          data: updatedRow.data as RowData,
          position: updatedRow.position,
          orderKey: updatedRow.orderKey ?? undefined,
          createdAt: updatedRow.createdAt,
          updatedAt: updatedRow.updatedAt,
        },
        previousData,
        operation: 'update' as const,
      }
    }

    assertRowInsert(table)

    if (wouldExceedRowLimit(rowLimit, table.rowCount, 1)) {
      throw new TableRowLimitError(rowLimit)
    }

    const insertedRowId = `row_${generateId().replace(/-/g, '')}`
    const insertedRow = await mutateTableRowsWithSecretProvenance(trx, {
      rows: [{ rowId: insertedRowId, provenance: data.secretProvenance }],
      rowState: 'new',
      mode: 'replace',
      mutate: async () => {
        const [row] = await trx
          .insert(userTableRows)
          .values({
            id: insertedRowId,
            tableId: data.tableId,
            workspaceId: data.workspaceId,
            data: data.data,
            position: await nextRowPosition(trx, data.tableId),
            orderKey: await resolveInsertOrderKey(trx, data.tableId),
            createdAt: now,
            updatedAt: now,
            ...(data.userId ? { createdBy: data.userId } : {}),
          })
          .returning()
        return { value: row, affectedRowIds: row ? [row.id] : [] }
      },
    })
    if (!insertedRow) throw new Error('Failed to insert table row')
    await options.readProvenance?.capture(trx, [insertedRow])

    return {
      row: {
        id: insertedRow.id,
        data: insertedRow.data as RowData,
        position: insertedRow.position,
        orderKey: insertedRow.orderKey ?? undefined,
        createdAt: insertedRow.createdAt,
        updatedAt: insertedRow.updatedAt,
      },
      operation: 'insert' as const,
    }
  })

  logger.debug(`Upserted (${result.operation}) row ${result.row.id} in table ${data.tableId}`, {
    requestId,
  })

  if (result.operation === 'insert') {
    notifyTableRowUsage({
      workspaceId: data.workspaceId,
      currentRowCount: table.rowCount,
      addedRows: 1,
      limit: rowLimit,
    })
    void fireTableTrigger(
      data.tableId,
      table.workspaceId,
      table.name,
      'insert',
      [result.row],
      null,
      written.schema,
      requestId
    )
  } else if (result.operation === 'update' && result.previousData) {
    const oldRows = new Map([[result.row.id, result.previousData]])
    void fireTableTrigger(
      data.tableId,
      table.workspaceId,
      table.name,
      'update',
      [result.row],
      oldRows,
      written.schema,
      requestId
    )
  }
  void runWorkflowColumn({
    tableId: table.id,
    workspaceId: table.workspaceId,
    rowIds: [result.row.id],
    mode: 'new',
    isManualRun: false,
    requestId,
    triggeredByUserId: data.userId,
    capabilityGovernedUserId: data.capabilityGovernedUserId,
    capabilityGovernedHoldsGrants: data.capabilityGovernedHoldsGrants,
  }).catch((err) => logger.error('auto-dispatch (upsertRow) failed:', err, { requestId }))

  return result
}

/**
 * Canonical ORDER BY for a table's rows, shared by `queryRows` (the paginated
 * list) and `findRowMatches` so a match's ordinal lines up with its index in
 * the list. Order: explicit data sort (if any) → fractional `order_key` → `id`.
 * The `id` tiebreak is always appended so equal keys order deterministically —
 * without it two separate query executions (a find vs a list page) could shuffle
 * ties and misalign ordinals.
 */
function buildRowOrderBySql(
  sort: Sort | undefined,
  tableName: string,
  columns: ColumnDefinition[]
): SQL {
  const primary = `${tableName}.order_key`
  const id = `${tableName}.id`
  if (sort && Object.keys(sort).length > 0) {
    const sortClause = buildSortClause(sort, tableName, columns)
    if (sortClause) {
      return sql.join([sortClause, sql.raw(primary), sql.raw(id)], sql.raw(', '))
    }
  }
  return sql.raw(`${primary}, ${id}`)
}

/** One matching cell from {@link findRowMatches}. */
export interface FindRowMatch {
  /** 0-based index of the row in the filtered+sorted view (aligns with the list query). */
  ordinal: number
  rowId: string
  /** Stable column id of the matching cell (the JSONB storage key), not the display name. */
  column: string
}

/**
 * Builds a SQL text expression that resolves a scanned select cell (`kv.value`,
 * keyed by `kv.key`) to its option **name(s)** — the label the user searches by,
 * not the stored id. Single-select maps the id to its name; multiselect joins the
 * array's option names. Non-select keys resolve to NULL. Returns `null` when the
 * schema has no select columns (caller keeps the plain id match). Option ids/names
 * are trusted schema data, escaped and embedded literally; the row alias is `o`.
 */
export function buildSelectFindNameExpr(columns: ColumnDefinition[]): string | null {
  const selectColumns = columns.filter((c) => columnTypeOf(c).storesOpaqueIds)
  if (selectColumns.length === 0) return null
  const esc = (s: string) => s.replace(/'/g, "''")
  const whens = selectColumns
    .map((col) => {
      const id = esc(getColumnId(col))
      const caseWhens = (col.options ?? [])
        .map((o) => `WHEN '${esc(o.id)}' THEN '${esc(o.name)}'`)
        .join(' ')
      const single = caseWhens ? `CASE kv.value ${caseWhens} ELSE kv.value END` : 'kv.value'
      if (col.multiple) {
        const elem = caseWhens ? `CASE e.v ${caseWhens} ELSE e.v END` : 'e.v'
        // `jsonb_array_elements_text` throws "cannot extract elements from a
        // scalar" on a JSON null — which a multiselect cell becomes when it is
        // cleared, cut, or has its last option removed — so the array arm has to
        // be gated on the cell actually being an array. Anything else falls back
        // to the single mapping, which also keeps a scalar left over from a
        // single→multi toggle searchable. Mirrors `buildSelectNameOrderExpr`.
        // `ORDER BY e.ord` keeps the joined label in stored order, so Find matches
        // the same text the grid renders, sorts by, and exports.
        return `WHEN kv.key = '${id}' THEN CASE WHEN jsonb_typeof(o.data->'${id}') = 'array' THEN (SELECT string_agg(${elem}, ', ' ORDER BY e.ord) FROM jsonb_array_elements_text(o.data->'${id}') WITH ORDINALITY AS e(v, ord)) ELSE ${single} END`
      }
      return `WHEN kv.key = '${id}' THEN ${single}`
    })
    .join(' ')
  return `CASE ${whens} ELSE NULL END`
}

/**
 * Case-insensitive substring search across every cell of a table's rows. Each
 * matching cell becomes a {@link FindRowMatch} carrying its row id, column, and
 * 0-based ordinal in the filtered+sorted view (so the client can page up to and
 * reveal it). `filter`/`sort` mirror the active list view via
 * {@link buildRowOrderBySql}, keeping ordinals aligned.
 *
 * Cost: one pass over the table's rows — `ILIKE` over `jsonb_each_text` cannot
 * use the JSONB GIN index, and the ordinal's `row_number()` needs every row
 * counted regardless. The planner can't estimate the lateral ILIKE (jsonb is
 * opaque to it), so left alone it seq-scans the entire shared relation and
 * disk-sorts the window input (measured 75s on a 1M-row table in a 12M-row
 * relation). `SET LOCAL` planner flags keep it tenant-bounded; on the default
 * order they additionally force the streaming `(table_id, order_key, id)` index
 * walk where `row_number()` needs no sort at all (measured 2s). A `pg_trgm` GIN
 * index on a text projection is the future accelerator if needed.
 */
export async function findRowMatches(
  table: TableDefinition,
  options: { q: string; filter?: Filter; sort?: Sort },
  requestId: string
): Promise<{
  matches: FindRowMatch[]
  truncated: boolean
}> {
  const tableName = USER_TABLE_ROWS_SQL_NAME
  const columns = table.schema.columns
  // Row data is keyed by stable column id, so scan/return JSONB keys as ids.
  const columnIds = columns.map(getColumnId)
  if (columnIds.length === 0) return { matches: [], truncated: false }

  // Same visibility rule as queryRows: don't surface rows a running delete job will remove.
  const deleteMask = await pendingDeleteMask(table)

  const baseConditions = and(
    eq(userTableRows.tableId, table.id),
    tableInWorkspace(table.id, table.workspaceId),
    deleteMask
  )
  let whereClause: SQL | undefined = baseConditions
  if (options.filter && Object.keys(options.filter).length > 0) {
    const filterClause = buildFilterClause(options.filter, tableName, columns)
    if (filterClause) whereClause = and(baseConditions, filterClause)
  }

  const orderBySql = buildRowOrderBySql(options.sort, tableName, columns)
  const pattern = `%${escapeLikePattern(options.q)}%`
  // Select cells store option ids; also match the resolved option name so a search
  // for the visible label finds the cell (the raw-id match below is kept too).
  const selectNameExpr = buildSelectFindNameExpr(columns)
  const nameMatchClause = selectNameExpr
    ? sql` OR (${sql.raw(selectNameExpr)}) ILIKE ${pattern}`
    : sql``

  const result = await db.transaction(async (trx) => {
    // Planner flags, not correctness: `enable_* = off` only penalizes a plan shape, so a
    // genuinely required sort still runs. Seqscan off keeps the scan inside the tenant's rows
    // (the lateral ILIKE is unestimatable, so the planner otherwise walks the whole shared
    // relation). On the default order, the remaining flags steer to the already-sorted
    // `(table_id, order_key, id)` index walk so the window function streams without a 100MB+
    // disk sort; a custom sort has no index to stream from, so those flags would only distort
    // that plan.
    await trx.execute(sql`SET LOCAL enable_seqscan = off`)
    if (!options.sort) {
      await trx.execute(sql`SET LOCAL enable_bitmapscan = off`)
      await trx.execute(sql`SET LOCAL enable_sort = off`)
      await trx.execute(sql`SET LOCAL max_parallel_workers_per_gather = 0`)
    }
    return trx.execute<{
      ordinal: string | number
      id: string
      column_name: string
    }>(sql`
      WITH ordered AS (
        SELECT id, data, row_number() OVER (ORDER BY ${orderBySql}) - 1 AS ordinal
        FROM ${userTableRows}
        WHERE ${whereClause}
      )
      SELECT o.ordinal, o.id, kv.key AS column_name
      FROM ordered o
      CROSS JOIN LATERAL jsonb_each_text(o.data) kv
      WHERE (kv.value ILIKE ${pattern}${nameMatchClause})
        AND ${inArray(sql`kv.key`, columnIds)}
      ORDER BY o.ordinal
      LIMIT ${TABLE_LIMITS.MAX_FIND_MATCHES + 1}
    `)
  })

  const all = Array.from(result)
  const truncated = all.length > TABLE_LIMITS.MAX_FIND_MATCHES
  const sliced = truncated ? all.slice(0, TABLE_LIMITS.MAX_FIND_MATCHES) : all
  const matches: FindRowMatch[] = sliced.map((r) => ({
    ordinal: Number(r.ordinal),
    rowId: r.id,
    column: r.column_name,
  }))

  logger.info(
    `Find "${options.q}" in table ${table.id}: ${matches.length} match(es)${truncated ? ' (truncated)' : ''}`,
    { requestId }
  )

  return { matches, truncated }
}

/**
 * Queries rows from a table with filtering, sorting, and pagination.
 *
 * Filter cost model: equality filters (`$eq`, `$in`) compile to JSONB
 * containment (`@>`) and hit the GIN (jsonb_path_ops) index on
 * `user_table_rows.data`. Range operators (`$gt`, `$gte`, `$lt`, `$lte`) and
 * `$contains` compile to `data->>'field'` text extraction and bypass the GIN
 * index — they fall back to a sequential scan of the rows for the table
 * (bounded only by the btree on `table_id`). Prefer equality on hot paths; set
 * `includeTotal: false` when the caller does not need the `COUNT(*)`.
 *
 * @param table - Table definition (provides id, workspaceId, and column schema for type-aware filter/sort casts)
 * @param options - Query options (filter, sort, limit, offset)
 * @param requestId - Request ID for logging
 * @returns Query result with rows and pagination info
 */

/**
 * `COUNT(*)` for a filtered view, kept inside the tenant's rows: measured
 * 12.7s → 1.0s counting a rare ILIKE filter on a 1M-row table inside a 12M-row
 * relation (see {@link withSeqscanOff} for why the planner gets this wrong).
 */
async function countRowsTenantBounded(whereClause: SQL | undefined): Promise<number> {
  return withSeqscanOff(async (trx) => {
    const [result] = await trx.select({ count: count() }).from(userTableRows).where(whereClause)
    return Number(result.count)
  })
}

export async function queryRows(
  table: TableDefinition,
  options: QueryOptions,
  requestId: string,
  readProvenance?: TableRowProvenanceReader
): Promise<QueryResult> {
  const {
    filter,
    predicate,
    sort,
    // No default: an undefined limit returns every matching row, bounded only by
    // the MAX_QUERY_RESULT_BYTES fail-fast guard below.
    limit,
    offset = 0,
    after,
    includeTotal = true,
    withExecutions = true,
    runStateBudgetBytes,
    columnIds,
  } = options

  const tableName = USER_TABLE_ROWS_SQL_NAME
  const columns = table.schema.columns

  // Hide rows a running delete job is about to remove — both the page and the count below share
  // this clause, so totals stay consistent with the visible rows.
  const deleteMask = await pendingDeleteMask(table)

  const baseConditions = and(
    eq(userTableRows.tableId, table.id),
    tableInWorkspace(table.id, table.workspaceId),
    deleteMask
  )

  // v2 predicate takes precedence over the legacy `$`-filter; both compile to a
  // WHERE through the same `fieldPredicate` leaf.
  const userClause = predicate
    ? buildPredicateClause(predicate, tableName, columns)
    : filter && Object.keys(filter).length > 0
      ? buildFilterClause(filter, tableName, columns)
      : undefined

  let whereClause = baseConditions
  if (userClause) {
    whereClause = and(baseConditions, userClause)
  }

  // Keyset seeks are only authoritative when the page order IS the
  // `(order_key, id)` index order: no custom sort. Order keys are NOT guaranteed
  // present — unkeyed rows sort last and the seek admits them explicitly.
  const keysetValid = !sort

  // Count and page drain are independent reads — run them concurrently so the
  // `includeTotal` hot path doesn't pay two serial round-trips. Filtered counts
  // go through the tenant-bounded variant (see countRowsTenantBounded); the
  // whole table's total is kept as rows are written, so it counts nothing.
  // The count uses the full-view WHERE (no cursor seek): totals cover the whole
  // view, not the remaining pages.
  /**
   * The delete mask counts as a filter: it injects JSONB predicates into `baseConditions`, which
   * is exactly the plan shape `countRowsTenantBounded` exists to keep off a seq scan of the shared
   * relation, and the kept total still includes the rows it hides.
   */
  const hasFilter = Boolean(userClause || deleteMask)
  const countPromise = includeTotal
    ? hasFilter
      ? countRowsTenantBounded(whereClause)
      : withReadGuards((trx) => readCurrentRowCount(table.id, table.workspaceId, trx))
    : null

  // The inbound seek is honored whenever there's no custom sort; `keysetValid`
  // only gates re-anchoring and plain-keyset cursor emission.
  const drainPromise = fetchRowsBounded({
    baseWhere: whereClause ?? baseConditions,
    orderBy: buildRowOrderBySql(sort, tableName, columns),
    sorted: Boolean(sort),
    keysetValid,
    seek: !sort ? after : undefined,
    startOffset: offset,
    limit,
    budgetBytes: TABLE_LIMITS.MAX_QUERY_RESULT_BYTES,
    pageCutBytes: getMaxPageBytes(),
    columnIds,
    projectInSql: Boolean(
      columnIds && columns.some((column) => !columnIds.has(getColumnId(column)))
    ),
    readProvenance,
  })

  const [fetched, totalCount] = await Promise.all([drainPromise, countPromise])
  const rows = fetched.rows

  /**
   * The budget is opt-in, not a property of reading run state.
   *
   * It exists for the public row reads, which publish a `413` and a documented
   * ceiling. The first-party grid reads run state too, at five times the row
   * limit, and has no such contract: applying the budget there turns a large
   * page into a hard failure — with an error naming a parameter the internal
   * route does not expose — where it previously rendered. Callers that publish
   * the ceiling pass it; callers that do not keep the unbounded read they had.
   */
  const executionsByRow =
    withExecutions && tableMayHaveRunState(table.schema)
      ? await loadExecutionsByRow(
          db,
          rows.map((r) => r.id),
          runStateBudgetBytes === undefined ? undefined : { budgetBytes: runStateBudgetBytes }
        )
      : null

  logger.debug(
    `Queried ${rows.length} rows from table ${table.id} (total: ${totalCount}, bytes: ${fetched.bytes}, more: ${fetched.hasMore})`,
    { requestId }
  )

  const mappedRows = rows.map((r) => ({
    id: r.id,
    data: r.data as RowData,
    executions: executionsByRow?.get(r.id) ?? {},
    position: r.position,
    orderKey: r.orderKey ?? undefined,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }))

  // Opaque next-page cursor: non-null whenever more matching rows exist beyond
  // this page — whether the page was cut by `limit` or by the byte budget. The
  // drain loop proves `hasMore` with a fetched-but-unreturned witness row.
  const lastRow = mappedRows[mappedRows.length - 1]
  const nextCursor =
    fetched.hasMore && lastRow
      ? encodeCursor({
          lastRow,
          keysetValid,
          nextOffset: offset + mappedRows.length,
          seekBase: fetched.anchor
            ? { anchor: fetched.anchor, offsetFromAnchor: fetched.anchorOffset }
            : undefined,
          sort,
          predicate,
          filter,
        })
      : null

  return {
    rows: mappedRows,
    rowCount: rows.length,
    totalCount,
    limit: limit ?? mappedRows.length,
    offset,
    nextCursor,
  }
}

export interface BoundedFetchParams {
  readProvenance?: TableRowProvenanceReader
  /** Tenant + delete-mask + user filter — WITHOUT any seek predicate. */
  baseWhere: SQL | undefined
  orderBy: SQL
  /** Custom sort present → per-batch withSeqscanOff (JSONB order is unestimatable). */
  sorted: boolean
  /** `(order_key, id)` order is authoritative → keyset re-anchoring + seeks. */
  keysetValid: boolean
  /** Inbound seek anchor (decoded keyset/compound cursor), if any. */
  seek?: TableRowsCursor
  /** Inbound offset — the whole-view offset, or the past-anchor offset of a compound cursor. */
  startOffset: number
  limit?: number
  /** Drain ceiling: sizes batches, and the fail-fast bound for an unbounded query. */
  budgetBytes: number
  /** Byte cut for a **bounded** page; defaults to 5MB and is environment-overridable. */
  pageCutBytes: number
  /** Stable column ids to keep in `data`; a row is measured as returned. */
  columnIds?: ReadonlySet<string>
  /**
   * Narrow `data` in SQL, so the columns left out are never sent. Worth it only when the
   * selection drops some of the table's columns: rebuilding nearly the whole value costs the
   * server more than sending it. Without it `columnIds` is applied to the fetched rows.
   */
  projectInSql?: boolean
}

export interface BoundedFetchResult {
  rows: Array<typeof userTableRows.$inferSelect>
  bytes: number
  /** Proven by a fetched-but-unreturned witness row — never inferred from page fullness. */
  hasMore: boolean
  /** Final keyset anchor, for compound-cursor emission when the last row is unkeyed. */
  anchor?: TableRowsCursor
  /** Rows consumed past `anchor` (0 when the anchor is the last returned row). */
  anchorOffset: number
}

/** Keeps only `columnIds` in a stored row's data (a column a row never wrote stays absent). */
function projectRowData(data: RowData, columnIds: ReadonlySet<string>): RowData {
  const projected: RowData = {}
  for (const columnId of columnIds) {
    if (Object.hasOwn(data, columnId)) projected[columnId] = data[columnId]
  }
  return projected
}

/**
 * The SELECT list of a drained row, with `data` narrowed to `sqlColumnIds` when given: a drain's
 * wall time tracks the bytes it pulls off the socket, not the server's work on them.
 *
 * Every function that reads a TOASTed `data` detoasts it again, so the value is read once: the
 * `|| '{}'` copy (kept from inlining by `OFFSET 0`) is the one detoast, and the object check, the
 * key scan and the key removal all read that copy. Removing the unselected keys, rather than
 * rebuilding the selected ones, returns the value untouched when a row wrote nothing else. A
 * value that is not an object projects to `{}`.
 */
function boundedRowFields(sqlColumnIds: ReadonlySet<string> | undefined) {
  if (!sqlColumnIds) return getTableColumns(userTableRows)
  const keys = sql.join(
    [...sqlColumnIds].map((columnId) => sql`${columnId}`),
    sql`, `
  )
  return {
    ...getTableColumns(userTableRows),
    data: sql<unknown>`(SELECT o.d - ARRAY(SELECT k FROM jsonb_object_keys(o.d) AS k WHERE k <> ALL(ARRAY[${keys}]::text[])) FROM (SELECT CASE WHEN jsonb_typeof(s.d) = 'object' THEN s.d ELSE '{}'::jsonb END AS d FROM (SELECT ${userTableRows.data} || '{}'::jsonb AS d OFFSET 0) AS s OFFSET 0) AS o)`.mapWith(
      userTableRows.data
    ),
  }
}

/**
 * Drains rows in adaptively-sized bounded batches until the caller's `limit`
 * or the byte ceiling ends the page. Never issues an unbounded SELECT: the
 * first batch is capped so its worst-case bytes stay within ~4× the budget at
 * the max row size, and later batches are sized from the observed average.
 *
 * Byte ceiling: an **unbounded** query (no `limit`) always fails fast at
 * `budgetBytes` — returning part of a result that promised everything would be
 * silent truncation. A **bounded** page cuts short at `pageCutBytes` and returns
 * a cursor, so clients must terminate on `nextCursor === null` rather than on
 * page fullness.
 *
 * Advance strategy: when `keysetValid`, the loop re-anchors on each consumed
 * keyed row and seeks `(order_key, id) > (anchor)` — delete-tolerant and an
 * index seek. A custom sort reads its order as ids from the inbound offset
 * and fetches the rows by id, all in one snapshot (see `drainSortedById`); any
 * other unanchored drain advances by OFFSET, where rows deleted mid-drain can
 * skip/duplicate exactly as cross-request offset paging already does.
 *
 * Always returns at least one row when any match exists, even if that row
 * alone exceeds the budget.
 */
export async function fetchRowsBounded(params: BoundedFetchParams): Promise<BoundedFetchResult> {
  const { baseWhere, orderBy, sorted, keysetValid, limit, budgetBytes, pageCutBytes, columnIds } =
    params

  const firstBatchCap = Math.max(1, Math.floor((4 * budgetBytes) / TABLE_LIMITS.MAX_ROW_SIZE_BYTES))

  // The byte ceiling that ends the drain: an unbounded query fails fast at the
  // budget; a bounded page cuts at the configured page budget.
  const cutBytes = limit === undefined ? budgetBytes : pageCutBytes

  const rows: Array<typeof userTableRows.$inferSelect> = []
  let bytes = 0
  let maxRowBytes = 0
  // What each consumed row cost to FETCH. A projection applied to the fetched
  // rows leaves the response bytes above tiny while the SELECT still returned
  // whole rows, so batch sizing must be bounded by this, not by the projected
  // average. Projected in SQL, the SELECT returns only what is measured.
  let fetchedBytes = 0
  let maxFetchedRowBytes = 0
  let hasMore = false
  let anchor = params.seek
  let anchorOffset = params.startOffset
  let consumedSinceAnchor = 0

  const nextBatchRows = (): number => {
    if (rows.length === 0) return Math.min(limit ?? firstBatchCap, firstBatchCap)
    const avg = Math.max(1, bytes / rows.length)
    // Bytes we may still fetch this batch. When a cut is active it's the
    // remainder of that cut; otherwise each batch gets a fresh budget's worth,
    // so a large bounded page keeps draining in real steps instead of degrading
    // to one row per query once cumulative bytes pass the budget.
    const remaining = Math.max(1, cutBytes === undefined ? budgetBytes : cutBytes - bytes)
    const byAverage = Math.ceil(remaining / avg) + 1
    const varianceCap = Math.ceil((8 * remaining) / Math.max(maxRowBytes, 1))
    // A batch may hold about one budget's worth of rows AS FETCHED, whatever the
    // projection keeps — without this a narrow selection over wide rows would
    // size the next batch from a few projected bytes and ask for thousands of
    // full rows. When the rows fetched are the rows returned, this is the
    // budget-sized batch the drain already takes.
    const fetchCap = Math.ceil(budgetBytes / Math.max(1, fetchedBytes / rows.length))
    // The fetched-size counterpart of varianceCap: once a wide row has been seen,
    // assume the next batch could be all that wide, so a run of small rows
    // cannot talk the average into an oversized SELECT.
    const fetchedVarianceCap = Math.ceil((8 * budgetBytes) / Math.max(maxFetchedRowBytes, 1))
    return Math.max(
      1,
      Math.min(
        byAverage,
        TABLE_LIMITS.QUERY_BATCH_MAX_ROWS,
        varianceCap,
        fetchCap,
        fetchedVarianceCap
      )
    )
  }

  const rowFields = boundedRowFields(params.projectInSql ? columnIds : undefined)

  /** Consumes one fetched row in page order; `true` when it ends the page instead. */
  const consumeRow = (
    fetchedRow: typeof userTableRows.$inferSelect,
    returnedRows: Array<typeof userTableRows.$inferSelect>
  ): boolean => {
    // Project before measuring — the budget is a promise about the response, so columns the
    // caller will never receive must not count — and in the caller's column order, which a
    // projection built in SQL does not keep.
    const row = columnIds
      ? { ...fetchedRow, data: projectRowData(fetchedRow.data as RowData, columnIds) }
      : fetchedRow
    const rowBytes = Buffer.byteLength(JSON.stringify(row.data))
    const rowFetchedBytes =
      columnIds && !params.projectInSql
        ? Buffer.byteLength(JSON.stringify(fetchedRow.data))
        : rowBytes
    if (cutBytes !== undefined && rows.length > 0 && bytes + rowBytes > cutBytes) {
      // Unbounded queries promise the ENTIRE result — a partial page would be
      // silent truncation, so fail fast instead (the drain has only fetched
      // ~budget bytes at this point, never the whole table).
      if (limit === undefined) {
        throw new TableQueryValidationError(
          `Query result exceeds the ${Math.floor(cutBytes / (1024 * 1024))}MB limit. Add a filter or a limit to narrow the result.`,
          'TABLE_QUERY_RESULT_TOO_LARGE'
        )
      }
      // Bounded page, byte cut opted in: `row` is the witness. Requires a
      // non-empty page so a single over-budget row is still returned alone.
      hasMore = true
      return true
    }
    // Limit cut: `row` is the +1 peek witness.
    if (rows.length === limit) {
      hasMore = true
      return true
    }
    rows.push(row)
    returnedRows.push(row)
    bytes += rowBytes
    fetchedBytes += rowFetchedBytes
    consumedSinceAnchor++
    if (rowBytes > maxRowBytes) maxRowBytes = rowBytes
    if (rowFetchedBytes > maxFetchedRowBytes) maxFetchedRowBytes = rowFetchedBytes
    if (keysetValid && row.orderKey) {
      anchor = { orderKey: row.orderKey, id: row.id }
      anchorOffset = 0
      consumedSinceAnchor = 0
    }
    return false
  }

  const runBatch = async (
    trx: DbTransaction,
    batchSeek: TableRowsCursor | undefined,
    batchOffset: number,
    ask: number
  ) => {
    const buildQuery = (executor: DbExecutor) => {
      if (!batchSeek) {
        const query = executor
          .select(rowFields)
          .from(userTableRows)
          .where(baseWhere)
          .orderBy(orderBy)
          .limit(ask)
        return batchOffset > 0 ? query.offset(batchOffset) : query
      }
      // The seek set is "every row after the anchor in `(order_key, id)` order". `order_key` is
      // nullable (rows predating the backfill, and forked rows that inherit a NULL key) and NULLs
      // sort LAST, so that set is the keyed rows past the anchor followed by the whole unkeyed
      // tail — the set the compound `{k,i,o}` cursor's `offsetFromAnchor` counts into. A bare
      // row-constructor comparison is NULL for unkeyed rows and would drop that tail. Admitting it
      // with `order_key IS NULL OR (...)` in one WHERE keeps the rows but defeats the
      // `(table_id, order_key, id)` seek: the scan starts at the table's first key and filters out
      // every row before the anchor. Each branch below is an index range on its own, each yields
      // at most the rows the page can reach, and the planner merges the two ordered streams.
      const reach = ask + batchOffset
      const keyedPastAnchor = executor
        .select(rowFields)
        .from(userTableRows)
        .where(
          and(
            baseWhere,
            sql`(${userTableRows.orderKey}, ${userTableRows.id}) > (${batchSeek.orderKey}, ${batchSeek.id})`
          )
        )
        .orderBy(orderBy)
        .limit(reach)
      const unkeyedTail = executor
        .select(rowFields)
        .from(userTableRows)
        .where(and(baseWhere, isNull(userTableRows.orderKey)))
        .orderBy(orderBy)
        .limit(reach)
      const query = keyedPastAnchor
        .unionAll(unkeyedTail)
        .orderBy(asc(userTableRows.orderKey), asc(userTableRows.id))
        .limit(ask)
      return batchOffset > 0 ? query.offset(batchOffset) : query
    }
    const batch = await buildQuery(trx)
    let cut = false
    const returnedRows: Array<typeof userTableRows.$inferSelect> = []
    for (const fetchedRow of batch) {
      if (consumeRow(fetchedRow, returnedRows)) {
        cut = true
        break
      }
    }
    await params.readProvenance?.capture(trx, returnedRows)
    return { cut, batchLength: batch.length }
  }

  /**
   * A custom sort orders by a key computed from every matching row's `data` — no index holds it,
   * so each statement that sorts re-reads and detoasts the whole view, however few rows it
   * returns. Advancing by OFFSET paid that pass once per batch. Instead the order is read as ids
   * only, in passes that each reach at least as far as a batch would have, and the rows are then
   * fetched by primary key in the same byte-sized batches, consumed in that order.
   * The id pass carries the same OFFSET, LIMIT reach, and tiebreak the batches did, and every
   * statement of the drain reads one REPEATABLE READ snapshot, so the passes and fetches return
   * exactly what one statement would have: every id read is fetched, in an order that still matches
   * its values, and the witness row and the next pass's offset count the same rows.
   */
  const drainSortedById = async (trx: DbTransaction) => {
    let idOffset = params.startOffset
    let idsExhausted = false
    let pendingIds: string[] = []
    while (true) {
      if (pendingIds.length === 0) {
        if (idsExhausted) return
        // A bounded page needs its remaining rows plus the witness. An unbounded drain starts
        // with a few first batches' worth, since most either end there or fail fast at the
        // budget; any later pass reaches as far as the largest batch could.
        const idsWanted =
          limit !== undefined
            ? limit - rows.length + 1
            : idOffset === params.startOffset
              ? 4 * firstBatchCap + 1
              : Number.POSITIVE_INFINITY
        const idAsk = Math.min(TABLE_LIMITS.QUERY_BATCH_MAX_ROWS, idsWanted)
        const idPage = await trx
          .select({ id: userTableRows.id })
          .from(userTableRows)
          .where(baseWhere)
          .orderBy(orderBy)
          .limit(idAsk)
          .offset(idOffset)
        pendingIds = idPage.map((idRow) => idRow.id)
        idOffset += pendingIds.length
        if (pendingIds.length < idAsk) idsExhausted = true
        if (pendingIds.length === 0) return
      }
      const limitRemaining = limit === undefined ? Number.POSITIVE_INFINITY : limit - rows.length
      const batchIds = pendingIds.splice(0, Math.min(nextBatchRows(), limitRemaining) + 1)
      const fetched = await trx
        .select(rowFields)
        .from(userTableRows)
        .where(and(baseWhere, inArray(userTableRows.id, batchIds)))
      const fetchedById = new Map(fetched.map((fetchedRow) => [fetchedRow.id, fetchedRow]))
      const returnedRows: Array<typeof userTableRows.$inferSelect> = []
      let cut = false
      for (const id of batchIds) {
        const fetchedRow = fetchedById.get(id)
        if (fetchedRow && consumeRow(fetchedRow, returnedRows)) {
          cut = true
          break
        }
      }
      await params.readProvenance?.capture(trx, returnedRows)
      if (cut) return
    }
  }

  /**
   * One transaction for the whole drain, not one per batch.
   *
   * The guards are identical on every batch — `seqscanOff` and `repeatableRead` are fixed for the
   * call — so opening a transaction per batch bought nothing and cost `BEGIN`, the `set_config`
   * statement and `COMMIT` on each one. A 1000-row page drains in two batches, so that was six
   * round trips of pure protocol on the critical path of the grid's first read.
   *
   * Row visibility is unchanged. Under READ COMMITTED (the unprovenance path) every statement
   * still takes its own snapshot, so a batch sees exactly what a separate transaction would have.
   * Under REPEATABLE READ (the provenance path) the batches now share one snapshot instead of
   * taking one each, which is strictly more consistent: a row and the sidecar captured for it can
   * no longer come from different points in time across a batch boundary. A sorted drain always
   * takes it: its id passes and row fetches are separate statements that only agree inside one
   * snapshot. The transaction is read-only, so it can never fail serialization.
   */
  const drainsSortedById = sorted && !params.seek
  await withReadGuards(
    async (trx) => {
      if (drainsSortedById) {
        await drainSortedById(trx)
        return
      }
      while (true) {
        const limitRemaining = limit === undefined ? Number.POSITIVE_INFINITY : limit - rows.length
        const target = Math.min(nextBatchRows(), limitRemaining)
        const ask = target + 1
        const { cut, batchLength } = await runBatch(
          trx,
          anchor,
          anchorOffset + consumedSinceAnchor,
          ask
        )
        if (cut) break
        // Short batch = the source is exhausted; hasMore stays false.
        if (batchLength < ask) break
      }
    },
    { seqscanOff: sorted, repeatableRead: drainsSortedById || Boolean(params.readProvenance) }
  )

  return {
    rows,
    bytes,
    hasMore,
    anchor,
    anchorOffset: anchorOffset + consumedSinceAnchor,
  }
}

/** The stored row without its executions sidecar. */
export type TableRowSummary = Omit<TableRow, 'executions'>

function selectRowRecord(
  tableId: string,
  rowId: string,
  workspaceId: string,
  executor: DbExecutor = db
) {
  return executor
    .select()
    .from(userTableRows)
    .where(
      and(
        eq(userTableRows.id, rowId),
        eq(userTableRows.tableId, tableId),
        tableInWorkspace(tableId, workspaceId)
      )
    )
    .limit(1)
}

function toRowSummary(row: Awaited<ReturnType<typeof selectRowRecord>>[number]): TableRowSummary {
  return {
    id: row.id,
    data: row.data as RowData,
    position: row.position,
    orderKey: row.orderKey ?? undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/**
 * One row without its executions sidecar, for the single-row read routes, which
 * project `id`/`data`/`position`/`createdAt`/`updatedAt` and never put executions
 * on the wire. Loading the sidecar for them is a query whose result is discarded.
 *
 * Not every `readTableRow` caller is such a surface: the Copilot `get_row` tool
 * spreads the row straight onto its result, so it used to hand the model an
 * executions map and no longer does. That narrowing is deliberate — the generated
 * tool contract never described the field, and the bulk `query_rows` path has
 * always returned an empty one — but it is a wire change, not a pure saving.
 *
 * Deliberately a separate function rather than a flag on {@link getRowById}: a
 * caller that forgets to pass the flag reads an empty sidecar and cannot tell
 * that from a row with no executions, whereas here the field simply is not on
 * the type.
 */
export async function getRowSummaryById(
  tableId: string,
  rowId: string,
  workspaceId: string,
  readProvenance?: TableRowProvenanceReader
): Promise<TableRowSummary | null> {
  const read = async (executor: DbExecutor) => {
    const [row] = await selectRowRecord(tableId, rowId, workspaceId, executor)
    const result = row ? toRowSummary(row) : null
    if (result) await readProvenance?.capture(executor, [result])
    return result
  }
  return readProvenance ? withReadGuards(read, { repeatableRead: true }) : read(db)
}

/** One row with its executions sidecar, for the write and background paths. */
export async function getRowById(
  tableId: string,
  rowId: string,
  workspaceId: string
): Promise<TableRow | null> {
  // The executions sidecar is keyed on the row id the caller already gave us, so
  // it does not depend on the row lookup — issuing both together makes this one
  // round trip instead of two. A miss pays one redundant sidecar read, which is
  // the rare path and costs no extra wall time.
  const [results, executions] = await Promise.all([
    selectRowRecord(tableId, rowId, workspaceId),
    loadExecutionsForRow(db, rowId),
  ])

  if (results.length === 0) return null

  return { ...toRowSummary(results[0]), executions }
}

/**
 * Verifies an explicit row selection against the canonical table/workspace in
 * bounded database chunks without materializing the complete row set.
 */
export async function requireTableRowIds(
  tableId: string,
  workspaceId: string,
  rowIds: string[]
): Promise<void> {
  for (let index = 0; index < rowIds.length; index += TABLE_LIMITS.DELETE_BATCH_SIZE) {
    const chunk = rowIds.slice(index, index + TABLE_LIMITS.DELETE_BATCH_SIZE)
    const [result] = await db
      .select({ count: count() })
      .from(userTableRows)
      .where(
        and(
          eq(userTableRows.tableId, tableId),
          tableInWorkspace(tableId, workspaceId),
          inArray(userTableRows.id, chunk)
        )
      )
    if (!result || Number(result.count) !== chunk.length) {
      throw new OrchestrationError('not_found', 'Row not found')
    }
  }
}

/** Internal: thrown inside `db.transaction` to roll back when the executions
 *  guard rejects a write. The outer `.catch` translates it into a `null` return. */
class GuardRejected extends Error {
  constructor() {
    super('cell-write guard rejected')
  }
}

/**
 * Updates a single row.
 *
 * @param data - Update data
 * @param table - Table definition
 * @param requestId - Request ID for logging
 * @param options - Internal persistence controls
 * @returns Updated row
 * @throws Error if row not found or validation fails
 */
export interface UpdateRowOptions extends RowWriteOptions {
  /**
   * Marks the write as the workflow/enrichment engine filling its own output
   * cells, which exempts it from the update lock. Set by `cell-write.ts` only —
   * see {@link assertRowUpdate}.
   */
  computedWrite?: boolean
}

/**
 * A row stores every cell in one jsonb `data` column, so a row update writes the changed cells as
 * an in-DB JSONB merge (`data = data || {changed}::jsonb`) rather than replacing the whole object.
 * Postgres evaluates the concat against the current committed row under its write lock, so
 * concurrent edits to DIFFERENT cells of the same row both survive instead of the last writer
 * clobbering the row from a stale read. Values come from the caller's already-coerced merged row;
 * only the changed keys are sent, so an empty change set is a no-op on `data`. Whole-row
 * replacement is `upsertRow`'s job, not this path (an update only ever adds/overwrites cells —
 * it never deletes a key — so a full-object write would only differ by being racy).
 */
function jsonbMergePatch(changedColumnIds: string[], coercedRow: RowData): SQL {
  const patch: RowData = {}
  for (const columnId of changedColumnIds) patch[columnId] = coercedRow[columnId]
  return sql`${userTableRows.data} || ${JSON.stringify(patch)}::jsonb`
}

function rowContentUpdate(data: SQL, now: Date) {
  return {
    data,
    updatedAt: sql`CASE WHEN ${userTableRows.data} IS DISTINCT FROM ${data}
      THEN ${now.toISOString()}::timestamp ELSE ${userTableRows.updatedAt} END`,
  }
}

/**
 * What {@link updateRow} does for an executions-only patch (no cell values), for many rows in
 * one transaction: lock the rows that still exist, then write every row's patch without a guard.
 * Rows that no longer exist are skipped, as the single write's not-found is. Fires nothing, as
 * the single write fires nothing for an executions-only patch.
 */
export async function writeRowExecutionsPatches(params: {
  tableId: string
  workspaceId: string
  patches: ReadonlyArray<{
    rowId: string
    executionsPatch: Record<string, RowExecutionMetadata | null>
  }>
}): Promise<void> {
  if (params.patches.length === 0) return
  await db.transaction(async (trx) => {
    const existing = await trx
      .select({ id: userTableRows.id })
      .from(userTableRows)
      .where(
        and(
          inArray(
            userTableRows.id,
            params.patches.map((patch) => patch.rowId)
          ),
          eq(userTableRows.tableId, params.tableId),
          tableInWorkspace(params.tableId, params.workspaceId)
        )
      )
      .orderBy(asc(userTableRows.id))
      .for('update')
    const existingIds = new Set(existing.map((row) => row.id))
    await writeExecutionsPatches(
      trx,
      params.tableId,
      params.patches
        .filter((patch) => existingIds.has(patch.rowId))
        .map((patch) => ({ rowId: patch.rowId, patch: patch.executionsPatch }))
    )
  })
}

/**
 * {@link rowContentUpdate} of {@link jsonbMergePatch} for many rows in one statement, each row
 * merging only its own changed cells. Updates of one row merge in order, as consecutive
 * statements would. Returns the ids it updated.
 */
async function updateRowContents(
  trx: DbTransaction,
  tableId: string,
  workspaceId: string,
  updates: ReadonlyArray<{ rowId: string; changedColumnIds: string[]; mergedData: RowData }>,
  now: Date
): Promise<Set<string>> {
  const patchByRow = new Map<string, RowData>()
  for (const { rowId, changedColumnIds, mergedData } of updates) {
    const patch = patchByRow.get(rowId) ?? {}
    for (const columnId of changedColumnIds) patch[columnId] = mergedData[columnId]
    patchByRow.set(rowId, patch)
  }
  const rows = JSON.stringify(Array.from(patchByRow, ([id, patch]) => ({ id, patch })))
  const content = rowContentUpdate(sql`${userTableRows.data} || target.patch`, now)
  const updated = await trx.execute<{ id: string }>(sql`
    UPDATE ${userTableRows}
    SET data = ${content.data}, updated_at = ${content.updatedAt}
    FROM jsonb_to_recordset(${rows}::jsonb) AS target(id text, patch jsonb)
    WHERE ${userTableRows.id} = target.id
      AND ${userTableRows.tableId} = ${tableId}
      AND ${tableInWorkspace(tableId, workspaceId)}
    RETURNING ${userTableRows.id} AS id
  `)
  return new Set(updated.map((row) => row.id))
}

export async function updateRow(
  data: UpdateRowData,
  table: TableDefinition,
  requestId: string,
  options: UpdateRowOptions = {}
): Promise<TableRow | null> {
  assertRowUpdate(table, patchColumnIds(data.data), { computedWrite: options.computedWrite })

  // Get existing row
  const existingRow = await getRowById(data.tableId, data.rowId, data.workspaceId)
  if (!existingRow) {
    throw new TableRowNotFoundError()
  }
  if (Object.keys(data.data).length === 0 && data.executionsPatch === undefined) {
    if (options.readProvenance) {
      const row = await getRowSummaryById(
        data.tableId,
        data.rowId,
        data.workspaceId,
        options.readProvenance
      )
      if (!row) throw new TableRowNotFoundError()
      return { ...row, executions: existingRow.executions }
    }
    return existingRow
  }

  // Merge partial update with existing row data so callers can pass only changed fields
  const mergedData = {
    ...(existingRow.data as RowData),
    ...data.data,
  }
  // Auto-clear exec records for workflow output columns the user just wiped
  // AND for downstream groups whose deps just changed. Surfaces the in-flight
  // downstream groups so the caller can cancel + re-run them.
  let { executionsPatch: effectiveExecutionsPatch, inFlightDownstreamGroups } =
    deriveExecClearsForDataPatch(
      data.data,
      table.schema,
      existingRow.executions,
      data.executionsPatch,
      mergedData
    )
  let mergedExecutions = applyExecutionsPatch(existingRow.executions, effectiveExecutionsPatch)

  // Validate size
  const sizeValidation = validateRowSize(mergedData)
  if (!sizeValidation.valid) {
    throw new OrchestrationError('validation', sizeValidation.errors.join(', '))
  }

  // Validate against schema
  const schemaValidation = coerceRowToSchema(
    mergedData,
    table.schema,
    options.uncoercibleValues,
    Object.keys(data.data)
  )
  if (!schemaValidation.valid) {
    throw new OrchestrationError(
      'validation',
      `Schema validation failed: ${schemaValidation.errors.join(', ')}`
    )
  }

  // Scoped to the columns this patch actually writes. A merge cannot newly
  // violate uniqueness on a column it leaves alone: that value is the one
  // already stored, and it satisfied the constraint when it was written. The
  // probe queries once per unique column, so on a table that has any unique
  // column this was several round trips on every edit, including edits nowhere
  // near one.
  //
  // What this does not cover is a duplicate that already exists, from a
  // constraint added to a column that already held one. Such a row is no longer
  // blocked from edits elsewhere in it. That is the intended outcome: an
  // unrelated cell edit should not fail on data it did not write, and blocking
  // it was never a repair mechanism.
  const patchedColumnIds = new Set(Object.keys(data.data))

  const now = new Date()

  // Cell-task partial writes pass `cancellationGuard` so the upsert into
  // `tableRowExecutions` is a no-op when (a) a stop click already wrote
  // `cancelled` for this run, or (b) a newer run has taken over the cell
  // with a different executionId. Authoritative cancel writes from
  // `cancelWorkflowGroupRuns` skip the guard entirely. Data + executions
  // commit in one transaction so a partial write can't leave the sidecar
  // and the row out of sync.
  const guard = data.cancellationGuard
  let persistedRow: typeof userTableRows.$inferSelect
  let written = table
  try {
    persistedRow = await db.transaction(async (trx) => {
      // An executions-only write stores no cell, so it has no schema to hold still.
      const live = patchedColumnIds.size > 0 ? await lockLiveTableSchema(trx, table) : table
      written = live
      if (live !== table) {
        const refit = refitRowToSchema(
          mergedData,
          { ...(existingRow.data as RowData), ...data.data },
          table.schema,
          live.schema,
          options.uncoercibleValues,
          Object.keys(data.data)
        )
        if (!refit.valid) {
          throw new OrchestrationError(
            'validation',
            `Schema validation failed: ${refit.errors.join(', ')}`
          )
        }
        ;({ executionsPatch: effectiveExecutionsPatch, inFlightDownstreamGroups } =
          deriveExecClearsForDataPatch(
            data.data,
            live.schema,
            existingRow.executions,
            data.executionsPatch,
            mergedData
          ))
        mergedExecutions = applyExecutionsPatch(existingRow.executions, effectiveExecutionsPatch)
      }
      const persistedData = jsonbMergePatch(
        Object.keys(data.data).filter((columnId) => Object.hasOwn(mergedData, columnId)),
        mergedData
      )
      const patchedUniqueColumns = getUniqueColumns(live.schema).filter((column) =>
        patchedColumnIds.has(getColumnId(column))
      )
      if (patchedUniqueColumns.length > 0) {
        // The value locks come first after the schema lock, so a concurrent write of the same
        // value commits before this check runs, or waits for this edit to commit.
        await lockUniqueValues(trx, live, [mergedData], patchedColumnIds)
        const uniqueValidation = await checkUniqueConstraintsDb(
          data.tableId,
          mergedData,
          // Narrowed to the patched unique columns, not just used as a gate: the
          // probe issues one SELECT per unique column it is given, so a table with
          // several would otherwise re-check all of them to validate a patch that
          // touched one. `schema` is read only for its unique columns here.
          { ...live.schema, columns: patchedUniqueColumns },
          data.rowId, // Exclude current row
          trx
        )
        if (!uniqueValidation.valid) {
          throw new OrchestrationError('validation', uniqueValidation.errors.join(', '))
        }
      }
      const mutate = async () => {
        const condition = and(
          eq(userTableRows.id, data.rowId),
          eq(userTableRows.tableId, data.tableId),
          tableInWorkspace(data.tableId, data.workspaceId)
        )
        /**
         * Execution metadata has its own sidecar clock. Lock the content row for
         * existence and cancellation atomicity without invalidating its provenance.
         */
        const [updatedRow] =
          patchedColumnIds.size > 0
            ? await trx
                .update(userTableRows)
                .set(rowContentUpdate(persistedData, now))
                .where(condition)
                .returning()
            : await trx.select().from(userTableRows).where(condition).for('update')
        if (!updatedRow) throw new TableRowNotFoundError()

        const result = await writeExecutionsPatch(
          trx,
          data.tableId,
          data.rowId,
          effectiveExecutionsPatch,
          guard
        )
        if (result === 'guard-rejected') {
          throw new GuardRejected()
        }
        return {
          value: updatedRow,
          affectedRowIds: [updatedRow.id],
        }
      }

      const row =
        patchedColumnIds.size === 0
          ? (await mutate()).value
          : await mutateTableRowsWithSecretProvenance(trx, {
              rows: [{ rowId: data.rowId, provenance: data.secretProvenance }],
              rowState: 'existing',
              mode: 'merge',
              mutate,
            })
      await options.readProvenance?.capture(trx, [row])
      return row
    })
  } catch (err) {
    if (err instanceof GuardRejected) return null
    throw err
  }

  logger.info(`Updated row ${data.rowId} in table ${data.tableId}`, { requestId })

  const updatedRow: TableRow = {
    ...toRowSummary(persistedRow),
    executions: mergedExecutions,
  }

  if (patchedColumnIds.size === 0) return updatedRow

  const oldRows = new Map([[data.rowId, existingRow.data as RowData]])
  void fireTableTrigger(
    data.tableId,
    table.workspaceId,
    table.name,
    'update',
    [updatedRow],
    oldRows,
    written.schema,
    requestId
  )

  // Auto-fire only on user-facing data edits. Internal callers that mutate
  // executions (cell-task partial/terminal writes, cancel writes) always pass
  // `executionsPatch` — re-dispatching from those would recursively spawn new
  // dispatches for every running/terminal write, flooding the dispatcher with
  // redundant pre-stamps that strand `pending` cells.
  const isInternalExecWrite = data.executionsPatch && Object.keys(data.executionsPatch).length > 0
  if (isInternalExecWrite) {
    return updatedRow
  }

  // Two passes:
  //  1. Cancel in-flight downstream groups whose dep just changed, then
  //     manually re-run them — the cancel writes `cancelled` per cell and
  //     `mode: 'incomplete' + isManualRun: true` wipes those entries and
  //     re-enqueues.
  //  2. `mode: 'new'` for groups that just had their exec entries cleared
  //     (own-output wipe OR terminal downstream dep-changed) — the
  //     dispatcher's `jsonb_exists_all` SQL filter lets the row through
  //     because at least one targeted group's exec is now missing.
  if (inFlightDownstreamGroups.length > 0) {
    void (async () => {
      try {
        await cancelWorkflowGroupRuns(data.tableId, data.rowId, {
          groupIds: inFlightDownstreamGroups,
        })
        await runWorkflowColumn({
          tableId: data.tableId,
          workspaceId: data.workspaceId,
          mode: 'incomplete',
          isManualRun: true,
          rowIds: [data.rowId],
          groupIds: inFlightDownstreamGroups,
          requestId,
          triggeredByUserId: data.actorUserId,
          capabilityGovernedUserId: data.capabilityGovernedUserId,
          capabilityGovernedHoldsGrants: data.capabilityGovernedHoldsGrants,
        })
      } catch (err) {
        logger.error('cancel+rerun for in-flight downstream groups failed:', err, { requestId })
      }
    })()
  }
  void runWorkflowColumn({
    tableId: data.tableId,
    workspaceId: data.workspaceId,
    rowIds: [data.rowId],
    mode: 'new',
    isManualRun: false,
    requestId,
    triggeredByUserId: data.actorUserId,
    capabilityGovernedUserId: data.capabilityGovernedUserId,
    capabilityGovernedHoldsGrants: data.capabilityGovernedHoldsGrants,
  }).catch((err) => logger.error('auto-dispatch (updateRow) failed:', err, { requestId }))

  return updatedRow
}

/**
 * Deletes a single row (hard delete).
 *
 * @param tableId - Table ID
 * @param rowId - Row ID to delete
 * @param workspaceId - Workspace ID for access control
 * @param requestId - Request ID for logging
 * @throws Error if row not found
 */
export async function deleteRow(
  table: TableDefinition,
  rowId: string,
  requestId: string
): Promise<void> {
  const proof = assertRowDelete(table)
  const deleted = await deleteOrderedRow({
    tableId: table.id,
    rowId,
    workspaceId: table.workspaceId,
    proof,
  })
  if (!deleted) throw new OrchestrationError('not_found', 'Row not found')

  logger.info(`Deleted row ${rowId} from table ${table.id}`, { requestId })
  void dispatchDeleteTriggers(table, [deleted], requestId)
}

type BulkUpdateMatch = { id: string; data: RowData }

function bulkUpdateValidationError(
  table: TableDefinition,
  row: BulkUpdateMatch,
  patch: RowData,
  policy: UncoercibleValuePolicy | undefined
): string | null {
  const mergedData = { ...row.data, ...patch }
  const sizeValidation = validateRowSize(mergedData)
  if (!sizeValidation.valid) return sizeValidation.errors.join(', ')

  const schemaValidation = coerceRowToSchema(mergedData, table.schema, policy, Object.keys(patch))
  return schemaValidation.valid ? null : schemaValidation.errors.join(', ')
}

/**
 * Validates the patch on its own, before any row is scanned, so a value the
 * column type cannot store is answered the same way whether the filter matches
 * rows or none. {@link validateBulkUpdateMatches} only runs once a page comes
 * back, which left a zero-match filter reporting success for a value the write
 * would never have accepted.
 *
 * Restricted to the columns the caller actually supplied a non-null value for:
 * absent columns must not raise a missing-required error on a partial patch,
 * and a patched null is left to the merged-row check that already polices it.
 * Pre-existing stored values are not in scope here at all, so the patched-keys
 * narrowing the merged check relies on is untouched.
 */
function validateBulkUpdatePatch(
  table: TableDefinition,
  patch: RowData,
  policy: UncoercibleValuePolicy | undefined
): void {
  const suppliedColumns = table.schema.columns.filter((column) => {
    const value = cellOf(patch, getColumnId(column))
    return value !== null && value !== undefined
  })
  if (suppliedColumns.length === 0) return

  const validation = coerceRowToSchema(
    { ...patch },
    { ...table.schema, columns: suppliedColumns },
    policy
  )
  if (!validation.valid) {
    throw new OrchestrationError('validation', validation.errors.join(', '))
  }
}

/**
 * The patch a bulk update writes against `live`: `raw` with the cells of columns deleted since
 * `previous` dropped, coerced with `policy`, and validated on its own (see
 * {@link validateBulkUpdatePatch}). The inline update derives its patch here, again whenever the
 * schema moves under it, and the background runner derives each batch's patch here, so the two
 * cannot disagree about what one request writes.
 */
export function deriveBulkUpdatePatch(
  raw: RowData,
  previous: TableSchema,
  live: TableDefinition,
  policy: UncoercibleValuePolicy | undefined
): RowData {
  const patch = { ...raw }
  dropDeletedColumns([patch], previous, live.schema)
  coerceRowValues(patch, live.schema, policy)
  validateBulkUpdatePatch(live, patch, policy)
  return patch
}

/** Validates a bounded page of rows against a bulk merge patch. */
function validateBulkUpdateMatches(
  table: TableDefinition,
  rows: BulkUpdateMatch[],
  patch: RowData,
  policy: UncoercibleValuePolicy | undefined
): void {
  for (const row of rows) {
    const error = bulkUpdateValidationError(table, row, patch, policy)
    if (error) throw new OrchestrationError('validation', `Row ${row.id}: ${error}`)
  }
}

/**
 * Refuses a bulk patch that writes a unique column into more than one row, and otherwise locks and
 * checks the one row's unique values. The value locks come first after the schema lock, so a
 * concurrent write of the same value is committed and visible to the check.
 */
async function assertBulkUpdateUnique(
  trx: DbTransaction,
  table: TableDefinition,
  rows: BulkUpdateMatch[],
  patch: RowData
): Promise<void> {
  const uniqueColumnsInUpdate = getUniqueColumns(table.schema).filter((column) =>
    Object.hasOwn(patch, getColumnId(column))
  )
  if (uniqueColumnsInUpdate.length === 0 || rows.length === 0) return
  if (rows.length > 1) {
    throw new OrchestrationError(
      'validation',
      `Cannot set unique column values when updating multiple rows. ` +
        `Columns with unique constraint: ${uniqueColumnsInUpdate.map((column) => column.name).join(', ')}. ` +
        `Updating ${rows.length} rows with the same value would violate uniqueness.`
    )
  }
  await lockUniqueValues(trx, table, [patch])
  const uniqueValidation = await checkUniqueConstraintsDb(
    table.id,
    { ...rows[0].data, ...patch },
    table.schema,
    rows[0].id,
    trx
  )
  if (!uniqueValidation.valid) {
    throw new OrchestrationError(
      'validation',
      `Unique constraint violation: ${uniqueValidation.errors.join(', ')}`
    )
  }
}

/**
 * Persists one bounded bulk-update page and returns the locked rows actually changed, with the
 * patch as written and the definition it was written against: re-coerced, and live, when the
 * schema changed since the caller prepared it.
 */
async function persistBulkUpdateBatch(params: {
  table: TableDefinition
  rows: BulkUpdateMatch[]
  /** The request's patch before coercion, re-derived when the schema moved. */
  raw: RowData
  patch: RowData
  patchJson: string
  filterClause: SQL
  now: Date
  secretProvenance: BulkUpdateData['secretProvenance']
  requestId: string
  uncoercibleValues: UncoercibleValuePolicy | undefined
}): Promise<{
  rows: BulkUpdateMatch[]
  affectedRowIds: string[]
  patch: RowData
  table: TableDefinition
}> {
  const { table: snapshot, rows, raw, filterClause, now, secretProvenance, requestId } = params
  const { uncoercibleValues } = params
  let { patch, patchJson } = params
  const ids = rows.map((row) => row.id)
  const persistedRows: BulkUpdateMatch[] = []
  let written = snapshot
  const affectedRowIds = await db.transaction(async (trx) => {
    const table = await lockLiveTableSchema(trx, snapshot, { statementMs: 60_000 })
    written = table
    if (table !== snapshot) {
      patch = deriveBulkUpdatePatch(raw, snapshot.schema, table, uncoercibleValues)
      validateBulkUpdateMatches(table, rows, patch, uncoercibleValues)
      patchJson = JSON.stringify(patch)
    }
    await assertBulkUpdateUnique(trx, table, rows, patch)
    return mutateTableRowsWithSecretProvenance(trx, {
      rows: ids.map((rowId) => ({ rowId, provenance: secretProvenance })),
      rowState: 'existing',
      mode: 'merge',
      mutate: async () => {
        const currentRows = await trx
          .select({ id: userTableRows.id, data: userTableRows.data })
          .from(userTableRows)
          .where(
            and(
              eq(userTableRows.tableId, table.id),
              tableInWorkspace(table.id, table.workspaceId),
              inArray(userTableRows.id, ids),
              filterClause
            )
          )
          .orderBy(asc(userTableRows.id))
        const skippedRowIds: string[] = []
        for (const currentRow of currentRows) {
          const row = { id: currentRow.id, data: currentRow.data as RowData }
          if (bulkUpdateValidationError(table, row, patch, uncoercibleValues))
            skippedRowIds.push(row.id)
          else persistedRows.push(row)
        }
        if (skippedRowIds.length > 0) {
          logger.warn(
            'Skipping rows concurrently changed to values that cannot accept the bulk patch',
            { requestId, tableId: table.id, rowIds: skippedRowIds }
          )
        }

        const validIds = persistedRows.map((row) => row.id)
        const affectedRowIds: string[] = []
        for (let index = 0; index < validIds.length; index += TABLE_LIMITS.UPDATE_BATCH_SIZE) {
          const batchIds = validIds.slice(index, index + TABLE_LIMITS.UPDATE_BATCH_SIZE)
          const updated = await trx
            .update(userTableRows)
            .set(rowContentUpdate(sql`${userTableRows.data} || ${patchJson}::jsonb`, now))
            .where(
              and(
                eq(userTableRows.tableId, table.id),
                tableInWorkspace(table.id, table.workspaceId),
                inArray(userTableRows.id, batchIds)
              )
            )
            .returning({ id: userTableRows.id })
          affectedRowIds.push(...updated.map((row) => row.id))
        }
        return { value: affectedRowIds, affectedRowIds }
      },
    })
  })
  return { rows: persistedRows, affectedRowIds, patch, table: written }
}

/** Emits trigger and enrichment side effects for one committed bulk-update page. */
function dispatchBulkUpdateEffects(
  table: TableDefinition,
  rows: BulkUpdateMatch[],
  affectedRowIds: string[],
  patch: RowData,
  now: Date,
  requestId: string,
  actorUserId: BulkUpdateData['actorUserId'],
  /** The gate's subject for the auto-fire pass; see {@link BulkUpdateData.capabilityGovernedUserId}. */
  capabilityGovernedUserId: string | null,
  /** Whether that person's access grants count: their own write, never a stand-in's. */
  capabilityGovernedHoldsGrants: boolean
): void {
  const affectedRowIdSet = new Set(affectedRowIds)
  const affectedRows = rows.filter((row) => affectedRowIdSet.has(row.id))
  if (affectedRows.length === 0) return

  const oldRows = new Map(affectedRows.map((row) => [row.id, row.data]))
  const updatedRows: TableRow[] = affectedRows.map((row) => ({
    id: row.id,
    data: { ...row.data, ...patch },
    executions: {},
    position: 0,
    createdAt: now,
    updatedAt: now,
  }))
  void fireTableTrigger(
    table.id,
    table.workspaceId,
    table.name,
    'update',
    updatedRows,
    oldRows,
    table.schema,
    requestId
  )
  void runWorkflowColumn({
    tableId: table.id,
    workspaceId: table.workspaceId,
    rowIds: affectedRowIds,
    mode: 'new',
    isManualRun: false,
    requestId,
    triggeredByUserId: actorUserId,
    capabilityGovernedUserId,
    capabilityGovernedHoldsGrants,
  }).catch((error) =>
    logger.error('auto-dispatch (updateRowsByFilter) failed:', error, { requestId })
  )
}

/**
 * Updates multiple rows matching a filter.
 *
 * @param table - Table definition (provides column schema for type-aware filter casts)
 * @param data - Bulk update data
 * @param requestId - Request ID for logging
 * @returns Bulk operation result
 */
export async function updateRowsByFilter(
  table: TableDefinition,
  data: BulkUpdateData,
  requestId: string,
  options: RowWriteOptions = {}
): Promise<BulkOperationResult> {
  assertRowUpdate(table, patchColumnIds(data.data))
  if (Object.keys(data.data).length === 0) {
    return { affectedCount: 0, affectedRowIds: [] }
  }

  const tableName = USER_TABLE_ROWS_SQL_NAME

  const filterClause = buildFilterClause(data.filter, tableName, table.schema.columns)
  if (!filterClause) {
    throw new OrchestrationError('validation', 'Filter is required for bulk update')
  }

  const baseConditions = and(
    eq(userTableRows.tableId, table.id),
    tableInWorkspace(table.id, table.workspaceId)
  )

  const patch = deriveBulkUpdatePatch(data.data, table.schema, table, options.uncoercibleValues)
  const uniqueColumnsInUpdate = uniqueColumnsInPatch(table.schema, patch)
  const patchJson = JSON.stringify(patch)
  const now = new Date()
  const limit = data.limit

  if (limit === undefined) {
    const cutoff = new Date()
    let matchingRowCount = 0
    let afterId: string | undefined

    while (true) {
      const page = await selectRowDataPage({
        tableId: table.id,
        workspaceId: table.workspaceId,
        cutoff,
        filterClause,
        afterId,
        limit: TABLE_LIMITS.UPDATE_BATCH_SIZE,
      })
      if (page.length === 0) break

      validateBulkUpdateMatches(table, page, patch, options.uncoercibleValues)
      matchingRowCount += page.length
      afterId = page[page.length - 1].id
      if (page.length < TABLE_LIMITS.UPDATE_BATCH_SIZE) break
    }

    if (matchingRowCount === 0) {
      return { affectedCount: 0, affectedRowIds: [] }
    }

    if (uniqueColumnsInUpdate.length > 0) {
      if (matchingRowCount > 1) {
        throw new OrchestrationError(
          'validation',
          `Cannot set unique column values when updating multiple rows. ` +
            `Columns with unique constraint: ${uniqueColumnsInUpdate.map((column) => column.name).join(', ')}. ` +
            `Updating ${matchingRowCount} rows with the same value would violate uniqueness.`
        )
      }
    }

    const affectedRowIds: string[] = []
    afterId = undefined
    while (true) {
      const batchRows = await selectRowDataPage({
        tableId: table.id,
        workspaceId: table.workspaceId,
        cutoff,
        filterClause,
        afterId,
        limit: TABLE_LIMITS.UPDATE_BATCH_SIZE,
      })
      if (batchRows.length === 0) break

      const nextAfterId = batchRows[batchRows.length - 1].id
      const persisted = await persistBulkUpdateBatch({
        table,
        rows: batchRows,
        raw: data.data,
        patch,
        patchJson,
        filterClause,
        now,
        secretProvenance: data.secretProvenance,
        requestId,
        uncoercibleValues: options.uncoercibleValues,
      })
      affectedRowIds.push(...persisted.affectedRowIds)
      dispatchBulkUpdateEffects(
        persisted.table,
        persisted.rows,
        persisted.affectedRowIds,
        persisted.patch,
        now,
        requestId,
        data.actorUserId,
        data.capabilityGovernedUserId,
        data.capabilityGovernedHoldsGrants
      )
      afterId = nextAfterId
      if (batchRows.length < TABLE_LIMITS.UPDATE_BATCH_SIZE) break
    }

    logger.info(`Updated ${affectedRowIds.length} rows in table ${table.id}`, { requestId })
    return { affectedCount: affectedRowIds.length, affectedRowIds }
  }

  const selectedRows = await withSeqscanOff(async (trx) =>
    trx
      .select({ id: userTableRows.id, data: userTableRows.data })
      .from(userTableRows)
      .where(and(baseConditions, filterClause))
      .orderBy(buildRowOrderBySql(undefined, tableName, table.schema.columns))
      .limit(limit)
  )
  const matchingRows = selectedRows.map((row) => ({ id: row.id, data: row.data as RowData }))
  if (matchingRows.length === 0) {
    return { affectedCount: 0, affectedRowIds: [] }
  }

  validateBulkUpdateMatches(table, matchingRows, patch, options.uncoercibleValues)
  if (uniqueColumnsInUpdate.length > 0) {
    if (matchingRows.length > 1) {
      throw new OrchestrationError(
        'validation',
        `Cannot set unique column values when updating multiple rows. ` +
          `Columns with unique constraint: ${uniqueColumnsInUpdate.map((column) => column.name).join(', ')}. ` +
          `Updating ${matchingRows.length} rows with the same value would violate uniqueness.`
      )
    }
  }

  const persisted = await persistBulkUpdateBatch({
    table,
    rows: matchingRows,
    raw: data.data,
    patch,
    patchJson,
    filterClause,
    now,
    secretProvenance: data.secretProvenance,
    requestId,
    uncoercibleValues: options.uncoercibleValues,
  })
  const { affectedRowIds } = persisted

  logger.info(`Updated ${affectedRowIds.length} rows in table ${table.id}`, { requestId })
  dispatchBulkUpdateEffects(
    persisted.table,
    persisted.rows,
    affectedRowIds,
    persisted.patch,
    now,
    requestId,
    data.actorUserId,
    data.capabilityGovernedUserId,
    data.capabilityGovernedHoldsGrants
  )

  return {
    affectedCount: affectedRowIds.length,
    affectedRowIds,
  }
}

/** One update of a batch, merged over its stored row and coerced to the schema. */
interface MergedRowUpdate {
  rowId: string
  changedColumnIds: string[]
  mergedData: RowData
  mergedExecutions: RowExecutions
  executionsPatch?: Record<string, RowExecutionMetadata | null>
  inFlightDownstreamGroups: string[]
}

/**
 * The unique columns each update of a batch changes, for its value locks and unique check. Like
 * `updateRow`, an update checks only the unique columns it changes: a value it leaves alone is the
 * one already stored, and updates that change none cost nothing here. The DB check skips the batch
 * rows that rewrite a column, so those rows are compared here by their final values,
 * keyed like the locks: two rows may trade values, but no two may end holding one value. A pair
 * neither of which changes the column is left alone, as the single-row write leaves it.
 */
function planBatchUpdateUniqueChecks(
  schema: TableSchema,
  updates: readonly MergedRowUpdate[]
): Array<{ rowId: string; mergedData: RowData; columns: ColumnDefinition[] }> {
  const uniqueColumns = getUniqueColumns(schema)
  const uniqueChecks: Array<{ rowId: string; mergedData: RowData; columns: ColumnDefinition[] }> =
    []
  if (uniqueColumns.length === 0) return uniqueChecks
  for (const { rowId, changedColumnIds, mergedData } of updates) {
    const changed = new Set(changedColumnIds)
    const columns = uniqueColumns.filter((column) => changed.has(getColumnId(column)))
    if (columns.length > 0) uniqueChecks.push({ rowId, mergedData, columns })
  }
  if (uniqueChecks.length === 0) return uniqueChecks
  for (const column of uniqueColumns) {
    const columnId = getColumnId(column)
    const holders = new Map<string, { rowId: string; changed: boolean }>()
    for (const { rowId, changedColumnIds, mergedData } of updates) {
      const value = mergedData[columnId]
      if (value === null || value === undefined) continue
      const changed = changedColumnIds.includes(columnId)
      const key = uniqueValueKey(value, column)
      const holder = holders.get(key)
      if (holder === undefined) {
        holders.set(key, { rowId, changed })
        continue
      }
      if (holder.rowId === rowId || !(changed || holder.changed)) continue
      const writer = changed ? rowId : holder.rowId
      const other = changed ? holder.rowId : rowId
      throw new OrchestrationError(
        'validation',
        `Row ${writer}: Column "${column.name}" must be unique. Value "${String(value)}" duplicates row ${other} in batch`
      )
    }
  }
  return uniqueChecks
}

export interface BatchUpdateRowsOptions extends RowWriteOptions {
  /**
   * Marks the batch as workflow/enrichment output cells (the backfill runner),
   * exempting it from the update lock. See {@link assertRowUpdate}.
   */
  computedWrite?: boolean
}

/**
 * Updates multiple rows with per-row data in a single transaction.
 * Avoids the race condition of parallel update_row calls overwriting each other.
 */
export async function batchUpdateRows(
  data: BatchUpdateByIdData,
  table: TableDefinition,
  requestId: string,
  options: BatchUpdateRowsOptions = {}
): Promise<BulkOperationResult> {
  if (data.updates.length === 0) {
    return { affectedCount: 0, affectedRowIds: [] }
  }
  const { result, dispatch } = await db.transaction((trx) =>
    batchUpdateRowsWithTx(trx, data, table, requestId, { ...options, lockSchema: true })
  )
  dispatch()
  return result
}

/**
 * Transaction-bound variant of `batchUpdateRows`: reads, validates and writes the patches inside
 * the caller's transaction, and returns the triggers and workflow-group dispatch to run once it
 * commits (they read through the global connection, so firing inside the transaction sees
 * nothing). Validates against `table` unless it passes `lockSchema`, so a caller that does not
 * reads `table` under the table's schema lock in this transaction.
 */
export async function batchUpdateRowsWithTx(
  trx: DbTransaction,
  data: BatchUpdateByIdData,
  table: TableDefinition,
  requestId: string,
  options: BatchUpdateRowsOptions & TxRowWriteOptions = {}
): Promise<{ result: BulkOperationResult; dispatch: () => void }> {
  if (data.updates.length === 0) {
    return { result: { affectedCount: 0, affectedRowIds: [] }, dispatch: () => {} }
  }

  // Doubles as the workflow-output backfill write path, which passes
  // `computedWrite` so a rebuild keeps working on an update-locked table.
  assertRowUpdate(
    table,
    data.updates.flatMap((u) => patchColumnIds(u.data)),
    { computedWrite: options.computedWrite }
  )

  const live = options.lockSchema
    ? await lockLiveTableSchema(trx, table, { statementMs: 60_000 })
    : table
  const rowIds = data.updates.map((u) => u.rowId)
  const existingRows = await trx
    .select({
      id: userTableRows.id,
      data: userTableRows.data,
    })
    .from(userTableRows)
    .where(
      and(
        eq(userTableRows.tableId, data.tableId),
        tableInWorkspace(data.tableId, data.workspaceId),
        inArray(userTableRows.id, rowIds)
      )
    )

  const executionsByRow = await loadExecutionsByRow(
    trx,
    existingRows.map((r) => r.id)
  )

  type ExistingRow = { data: RowData; executions: RowExecutions }
  const existingMap = new Map<string, ExistingRow>(
    existingRows.map((r) => [
      r.id,
      { data: r.data as RowData, executions: executionsByRow.get(r.id) ?? {} },
    ])
  )

  const missing = rowIds.filter((id) => !existingMap.has(id))
  if (missing.length > 0) {
    throw new OrchestrationError('validation', `Rows not found: ${missing.join(', ')}`)
  }

  const mergedUpdates: MergedRowUpdate[] = []
  for (const update of data.updates) {
    const existing = existingMap.get(update.rowId)!
    const merged = { ...existing.data, ...update.data }
    // Auto-clear exec records for workflow output columns the user just
    // wiped AND downstream dep-changed terminal groups — same rationale as
    // `updateRow`. Per-row in-flight downstream groups are surfaced so we
    // can run the cancel+rerun orchestration after the batch commits.
    const { executionsPatch: effectiveExecutionsPatch, inFlightDownstreamGroups } =
      deriveExecClearsForDataPatch(
        update.data,
        table.schema,
        existing.executions,
        update.executionsPatch,
        merged
      )
    const mergedExecutions = applyExecutionsPatch(existing.executions, effectiveExecutionsPatch)

    const sizeValidation = validateRowSize(merged)
    if (!sizeValidation.valid) {
      throw new OrchestrationError(
        'validation',
        `Row ${update.rowId}: ${sizeValidation.errors.join(', ')}`
      )
    }

    const schemaValidation = coerceRowToSchema(
      merged,
      table.schema,
      options.uncoercibleValues,
      Object.keys(update.data)
    )
    if (!schemaValidation.valid) {
      throw new OrchestrationError(
        'validation',
        `Row ${update.rowId}: ${schemaValidation.errors.join(', ')}`
      )
    }

    mergedUpdates.push({
      rowId: update.rowId,
      changedColumnIds: Object.keys(update.data),
      mergedData: merged,
      mergedExecutions,
      executionsPatch: effectiveExecutionsPatch,
      inFlightDownstreamGroups,
    })
  }

  let uniqueChecks = planBatchUpdateUniqueChecks(table.schema, mergedUpdates)

  const now = new Date()
  const written = live

  const affectedRowIds = await (async () => {
    if (live !== table) {
      for (const [index, update] of mergedUpdates.entries()) {
        const request = data.updates[index]
        const existing = existingMap.get(update.rowId)!
        const refit = refitRowToSchema(
          update.mergedData,
          { ...existing.data, ...request.data },
          table.schema,
          live.schema,
          options.uncoercibleValues,
          update.changedColumnIds
        )
        if (!refit.valid) {
          throw new OrchestrationError(
            'validation',
            `Row ${update.rowId}: ${refit.errors.join(', ')}`
          )
        }
        update.changedColumnIds = update.changedColumnIds.filter((columnId) =>
          Object.hasOwn(update.mergedData, columnId)
        )
        const cleared = deriveExecClearsForDataPatch(
          request.data,
          live.schema,
          existing.executions,
          request.executionsPatch,
          update.mergedData
        )
        update.executionsPatch = cleared.executionsPatch
        update.inFlightDownstreamGroups = cleared.inFlightDownstreamGroups
        update.mergedExecutions = applyExecutionsPatch(existing.executions, cleared.executionsPatch)
      }
      uniqueChecks = planBatchUpdateUniqueChecks(live.schema, mergedUpdates)
    }
    if (uniqueChecks.length > 0) {
      await lockUniqueValues(
        trx,
        live,
        uniqueChecks.map(({ mergedData, columns }) =>
          Object.fromEntries(
            columns.map((column) => [getColumnId(column), mergedData[getColumnId(column)]])
          )
        )
      )
      // A column's DB check skips only the batch rows that rewrite that column, which the in-batch
      // check compared by final value. A batch row that keeps its value stays in the DB check: the
      // batch read it before locking, so a concurrent edit may have changed it since.
      const writersByColumn = new Map<string, Set<string>>()
      for (const { rowId, columns } of uniqueChecks) {
        for (const column of columns) {
          const columnId = getColumnId(column)
          const writers = writersByColumn.get(columnId) ?? new Set<string>()
          writers.add(rowId)
          writersByColumn.set(columnId, writers)
        }
      }
      const conflict = await findBatchUpdateUniqueConflict(
        data.tableId,
        uniqueChecks,
        writersByColumn,
        trx
      )
      if (conflict) {
        throw new OrchestrationError('validation', `Row ${conflict.rowId}: ${conflict.message}`)
      }
    }
    return mutateTableRowsWithSecretProvenance(trx, {
      rows: mergedUpdates.map((update) => ({
        rowId: update.rowId,
        provenance: data.secretProvenanceByRowId?.[update.rowId],
      })),
      rowState: 'existing',
      mode: 'merge',
      mutate: async () => {
        const affectedRowIds: string[] = []
        for (let i = 0; i < mergedUpdates.length; i += TABLE_LIMITS.UPDATE_BATCH_SIZE) {
          const batch = mergedUpdates.slice(i, i + TABLE_LIMITS.UPDATE_BATCH_SIZE)
          const updated = await updateRowContents(trx, data.tableId, data.workspaceId, batch, now)
          affectedRowIds.push(
            ...batch.filter(({ rowId }) => updated.has(rowId)).map((u) => u.rowId)
          )
          await writeExecutionsPatches(
            trx,
            data.tableId,
            batch.map(({ rowId, executionsPatch }) => ({ rowId, patch: executionsPatch }))
          )
        }
        return { value: affectedRowIds, affectedRowIds }
      },
    })
  })()

  logger.info(`Batch updated ${affectedRowIds.length} rows in table ${data.tableId}`, { requestId })

  const affectedRowIdSet = new Set(affectedRowIds)
  const oldRowsForTrigger = new Map(
    data.updates
      .filter((update) => affectedRowIdSet.has(update.rowId))
      .map((update) => [update.rowId, existingMap.get(update.rowId)!.data])
  )
  const updatedRowsForTrigger: TableRow[] = mergedUpdates
    .filter((update) => affectedRowIdSet.has(update.rowId))
    .map(({ rowId, mergedData, mergedExecutions }) => ({
      id: rowId,
      data: mergedData,
      executions: mergedExecutions,
      position: 0,
      createdAt: now,
      updatedAt: now,
    }))
  const dispatch = () => {
    if (updatedRowsForTrigger.length > 0) {
      void fireTableTrigger(
        data.tableId,
        table.workspaceId,
        table.name,
        'update',
        updatedRowsForTrigger,
        oldRowsForTrigger,
        written.schema,
        requestId
      )
    }
    // Cancel+rerun for in-flight downstream groups whose deps just changed —
    // same orchestration as single-row `updateRow`. Without this, batch
    // updates would leave running workflows reading stale dep values. Rows
    // that share the same downstream groups share one cancel and one
    // manual-incomplete dispatch, since `groupIds` applies to every row a
    // call covers.
    const rowIdsByDownstreamGroups = new Map<string, { groupIds: string[]; rowIds: string[] }>()
    for (const update of mergedUpdates) {
      if (!affectedRowIdSet.has(update.rowId) || update.inFlightDownstreamGroups.length === 0) {
        continue
      }
      const groupIds = [...update.inFlightDownstreamGroups].sort()
      const key = groupIds.join('\u0000')
      const entry = rowIdsByDownstreamGroups.get(key)
      if (entry) entry.rowIds.push(update.rowId)
      else rowIdsByDownstreamGroups.set(key, { groupIds, rowIds: [update.rowId] })
    }
    if (rowIdsByDownstreamGroups.size > 0) {
      void (async () => {
        try {
          for (const { groupIds, rowIds } of rowIdsByDownstreamGroups.values()) {
            await cancelWorkflowGroupRuns(data.tableId, undefined, { groupIds, rowIds })
            await runWorkflowColumn({
              tableId: data.tableId,
              workspaceId: data.workspaceId,
              mode: 'incomplete',
              isManualRun: true,
              rowIds,
              groupIds,
              requestId,
              triggeredByUserId: data.actorUserId,
              capabilityGovernedUserId: data.capabilityGovernedUserId,
              capabilityGovernedHoldsGrants: data.capabilityGovernedHoldsGrants,
            })
          }
        } catch (err) {
          logger.error('cancel+rerun for in-flight downstream groups (batch) failed:', err, {
            requestId,
          })
        }
      })()
    }
    if (updatedRowsForTrigger.length > 0) {
      void runWorkflowColumn({
        tableId: table.id,
        workspaceId: table.workspaceId,
        rowIds: updatedRowsForTrigger.map((r) => r.id),
        mode: 'new',
        isManualRun: false,
        requestId,
        triggeredByUserId: data.actorUserId,
        capabilityGovernedUserId: data.capabilityGovernedUserId,
        capabilityGovernedHoldsGrants: data.capabilityGovernedHoldsGrants,
      }).catch((err) => logger.error('auto-dispatch (batchUpdateRows) failed:', err, { requestId }))
    }
  }

  return { result: { affectedCount: affectedRowIds.length, affectedRowIds }, dispatch }
}

/**
 * Deletes multiple rows matching a filter.
 *
 * @param table - Table definition (provides column schema for type-aware filter casts)
 * @param data - Bulk delete data
 * @param requestId - Request ID for logging
 * @returns Bulk operation result
 */
export async function deleteRowsByFilter(
  table: TableDefinition,
  data: BulkDeleteData,
  requestId: string
): Promise<BulkOperationResult> {
  const proof = assertRowDelete(table)

  const tableName = USER_TABLE_ROWS_SQL_NAME

  // Build filter clause
  const filterClause = buildFilterClause(data.filter, tableName, table.schema.columns)
  if (!filterClause) {
    throw new OrchestrationError('validation', 'Filter is required for bulk delete')
  }

  // Find matching rows
  const baseConditions = and(
    eq(userTableRows.tableId, table.id),
    tableInWorkspace(table.id, table.workspaceId)
  )

  const limit = data.limit
  const deletedRowIds: string[] = []
  if (limit === undefined) {
    const cutoff = new Date()
    let afterId: string | undefined
    while (true) {
      const page = await selectRowIdPage({
        tableId: table.id,
        workspaceId: table.workspaceId,
        cutoff,
        filterClause,
        afterId,
        limit: TABLE_LIMITS.DELETE_PAGE_SIZE,
      })
      if (page.length === 0) break
      const nextAfterId = page[page.length - 1]
      for (let index = 0; index < page.length; index += TABLE_LIMITS.DELETE_BATCH_SIZE) {
        const deletedIds = await deleteOrderedRowsByIds({
          tableId: table.id,
          workspaceId: table.workspaceId,
          rowIds: page.slice(index, index + TABLE_LIMITS.DELETE_BATCH_SIZE),
          proof,
          onDeleted: (rows) => dispatchDeleteTriggers(table, rows, requestId),
        })
        deletedRowIds.push(...deletedIds)
      }
      afterId = nextAfterId
      if (page.length < TABLE_LIMITS.DELETE_PAGE_SIZE) break
    }
  } else {
    const matchingRows = await withSeqscanOff(async (trx) =>
      trx
        .select({ id: userTableRows.id })
        .from(userTableRows)
        .where(and(baseConditions, filterClause))
        .orderBy(buildRowOrderBySql(undefined, tableName, table.schema.columns))
        .limit(limit)
    )
    const rowIds = matchingRows.map((row) => row.id)
    if (rowIds.length > 0) {
      const deletedIds = await deleteOrderedRowsByIds({
        tableId: table.id,
        workspaceId: table.workspaceId,
        rowIds,
        proof,
        onDeleted: (rows) => dispatchDeleteTriggers(table, rows, requestId),
      })
      deletedRowIds.push(...deletedIds)
    }
  }

  if (deletedRowIds.length === 0) return { affectedCount: 0, affectedRowIds: [] }

  logger.info(`Deleted ${deletedRowIds.length} rows from table ${table.id}`, { requestId })

  return {
    affectedCount: deletedRowIds.length,
    affectedRowIds: deletedRowIds,
  }
}

/**
 * Transaction-bound variant of `deleteRowsByIds`: deletes the rows in the caller's transaction and
 * returns the delete triggers to fire once it commits.
 */
export async function deleteRowsByIdsWithTx(
  trx: DbTransaction,
  table: TableDefinition,
  rowIds: string[],
  requestId: string
): Promise<{ deletedRowIds: string[]; dispatch: () => void }> {
  const proof = assertRowDelete(table)
  const deleted = await deleteOrderedRowsByIdsWithTx(trx, {
    tableId: table.id,
    workspaceId: table.workspaceId,
    rowIds: Array.from(new Set(rowIds)),
    proof,
  })
  logger.info(`Deleted ${deleted.length} rows by ID from table ${table.id}`, { requestId })
  return {
    deletedRowIds: deleted.map((row) => row.id),
    dispatch: () => void dispatchDeleteTriggers(table, deleted, requestId),
  }
}

/**
 * Deletes rows by their IDs.
 *
 * @param data - Row IDs and table context
 * @param requestId - Request ID for logging
 * @returns Deletion result with deleted/missing row IDs
 */
export async function deleteRowsByIds(
  table: TableDefinition,
  data: BulkDeleteByIdsData,
  requestId: string
): Promise<BulkDeleteByIdsResult> {
  const proof = assertRowDelete(table)

  const uniqueRequestedRowIds = Array.from(new Set(data.rowIds))

  const deletedIds = await deleteOrderedRowsByIds({
    tableId: data.tableId,
    workspaceId: data.workspaceId,
    rowIds: uniqueRequestedRowIds,
    proof,
    onDeleted: (rows) => dispatchDeleteTriggers(table, rows, requestId),
  })

  const deletedIdSet = new Set(deletedIds)
  const missingRowIds = uniqueRequestedRowIds.filter((id) => !deletedIdSet.has(id))

  logger.info(`Deleted ${deletedIds.length} rows by ID from table ${data.tableId}`, { requestId })
  return {
    deletedCount: deletedIds.length,
    deletedRowIds: deletedIds,
    requestedCount: uniqueRequestedRowIds.length,
    missingRowIds,
  }
}
