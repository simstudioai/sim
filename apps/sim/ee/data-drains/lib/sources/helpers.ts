import { db } from '@sim/db'
import { workspace } from '@sim/db/schema'
import { eq, getTableColumns, type SQL, sql } from 'drizzle-orm'
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import { materializeExecutionDataForDisplay } from '@/lib/logs/execution/trace-store'
import { DATA_DRAIN_LIMITS } from '@/ee/data-drains/lib/limits'
import { droppableFields } from '@/ee/data-drains/lib/reduced-record'
import type { DrainRow } from '@/ee/data-drains/lib/types'

export type SourceTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** Tests workspace ownership in SQL without loading the organization's workspace IDs. */
export function workspaceInOrganization(column: PgColumn, organizationId: string): SQL {
  return sql`exists (
    select 1 from ${workspace}
    where ${workspace.id} = ${column} and ${workspace.organizationId} = ${organizationId}
  )`
}

interface SourcePageQuery<TRow> {
  table: PgTable
  idColumn: PgColumn
  /** The columns `read` loads, when that is not the whole table. */
  columns?: Record<string, PgColumn>
  condition: SQL | undefined
  orderBy: SQL[]
  chunkSize: number
  read(tx: SourceTransaction, ids: string[]): Promise<TRow[]>
}

/** Runs `work` under one immutable read snapshot. */
export function inSourceSnapshot<T>(work: (tx: SourceTransaction) => Promise<T>): Promise<T> {
  return db.transaction(work, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}

/**
 * Reads a row that is over the record limit without its largest columns, which PostgreSQL measures
 * so they are never loaded. The columns left out are null and named in `truncatedFields`.
 */
async function readReducedRow<TRow>(
  tx: SourceTransaction,
  query: SourcePageQuery<TRow>,
  id: string,
  rowBytes: number
): Promise<(TRow & DrainRow) | undefined> {
  const columns: Record<string, PgColumn> = query.columns ?? getTableColumns(query.table)
  const [sizes] = await tx
    .select(
      Object.fromEntries(
        Object.entries(columns).map(([name, column]) => [
          name,
          sql<number>`coalesce(octet_length(to_json(${column})::text), 0)`.mapWith(Number),
        ])
      )
    )
    .from(query.table)
    .where(eq(query.idColumn, id))
    .limit(1)
  if (!sizes) return undefined

  const truncatedFields: string[] = []
  let bytes = rowBytes
  for (const name of droppableFields(sizes)) {
    if (bytes <= DATA_DRAIN_LIMITS.maxRowBytes) break
    truncatedFields.push(name)
    bytes -= sizes[name]
  }
  const [row]: unknown[] = await tx
    .select({
      ...columns,
      ...Object.fromEntries(truncatedFields.map((name) => [name, sql`null`])),
    })
    .from(query.table)
    .where(eq(query.idColumn, id))
    .limit(1)
  return row ? { ...(row as TRow), truncatedFields } : undefined
}

/**
 * Reads one page of rows in cursor order. PostgreSQL measures every row before any is loaded, and
 * a row over the record limit is read without its largest columns.
 */
export async function readBoundedRows<TRow extends DrainRow & { id: string }>(
  tx: SourceTransaction,
  query: SourcePageQuery<TRow>
): Promise<(TRow & DrainRow)[]> {
  const measured = query.columns
    ? sql`json_build_object(${sql.join(
        Object.entries(query.columns).flatMap(([name, column]) => [
          sql`${name}::text`,
          sql`${column}`,
        ]),
        sql`, `
      )})`
    : sql`row_to_json(${query.table})`
  const candidates = await tx
    .select({
      id: sql<string>`${query.idColumn}`,
      bytes: sql<number>`octet_length((${measured})::text)`.mapWith(Number),
    })
    .from(query.table)
    .where(query.condition)
    .orderBy(...query.orderBy)
    .limit(Math.min(query.chunkSize, DATA_DRAIN_LIMITS.pageRows))

  const wholeIds = candidates
    .filter((candidate) => candidate.bytes <= DATA_DRAIN_LIMITS.maxRowBytes)
    .map((candidate) => candidate.id)
  const wholeRows = new Map<string, TRow & DrainRow>()
  if (wholeIds.length > 0) {
    for (const row of await query.read(tx, wholeIds)) wholeRows.set(row.id, row)
  }
  const rows: (TRow & DrainRow)[] = []
  for (const { id, bytes } of candidates) {
    const row = wholeRows.get(id) ?? (await readReducedRow(tx, query, id, bytes))
    if (row) rows.push(row)
  }
  return rows
}

/** {@link readBoundedRows} in a snapshot of its own. */
export function readBoundedSourcePage<TRow extends DrainRow & { id: string }>(
  query: SourcePageQuery<TRow>
): Promise<(TRow & DrainRow)[]> {
  return inSourceSnapshot((tx) => readBoundedRows(tx, query))
}

interface ExecutionLogRow extends DrainRow {
  executionId: string
  workspaceId: string | null
  executionData: unknown
}

/**
 * `row` with its execution data loaded from the archive when it lives there. An archive over the
 * record limit is left out and named in `truncatedFields`; a missing one still fails the run.
 */
export async function withExecutionData<TRow extends ExecutionLogRow>(
  row: TRow,
  workflowId: string | null
): Promise<TRow> {
  const truncatedFields = row.truncatedFields ?? []
  if (truncatedFields.includes('executionData')) return row
  try {
    const executionData = await materializeExecutionDataForDisplay(
      row.executionData as Record<string, unknown> | null,
      {
        workspaceId: row.workspaceId,
        workflowId,
        executionId: row.executionId,
        maxBytes: DATA_DRAIN_LIMITS.maxRowBytes,
      }
    )
    return { ...row, executionData }
  } catch (error) {
    if (!isPayloadSizeLimitError(error)) throw error
    return {
      ...row,
      executionData: null,
      truncatedFields: [...truncatedFields, 'executionData'],
    }
  }
}
