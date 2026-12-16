import { isDeepStrictEqual } from 'node:util'
import { AuditAction, AuditResourceType } from '@sim/audit'
import { type Principal, resolvePrincipalAttribution } from '@sim/auth/principal'
import { db } from '@sim/db'
import { createLogger, getRequestContext } from '@sim/logger'
import { getPostgresCancellationReason } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { isPlainRecord, toRecord } from '@sim/utils/object'
import {
  admitContent,
  admitWrittenContent,
  ContentRefusedError,
  capabilityGovernedPrincipalUserId,
  isCopilotPrincipal,
  mustClassifyContent,
  type WorkspaceUseCaseAuditRollup,
} from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { isPrivateSecretProvenanceScopeCompatible } from '@/lib/execution/durable-secret-provenance'
import type {
  BulkDeleteByIdsResult,
  BulkOperationResult,
  EnrichmentRunDetail,
  Filter,
  ReplaceRowsResult,
  RowData,
  RowExecutionMetadata,
  RowExecutions,
  Sort,
  SortSpec,
  TableDefinition,
  TablePredicate,
  TableRow,
  TableRowSecretProvenanceWrite,
  TableRowsCursor,
  WorkflowGroup,
} from '@/lib/table'
import {
  batchInsertRows,
  batchUpdateRows,
  deleteRow,
  deleteRowsByFilter,
  deleteRowsByIds,
  findRowMatches,
  getRowSummaryById,
  insertRow,
  queryRows,
  replaceTableRows as replaceTableRowsPrimitive,
  rowDataNameToId,
  sortSpecNamesToIds,
  TABLE_LIMITS,
  type TableRowSummary,
  updateRow,
  updateRowsByFilter,
  upsertRow,
  validateBatchRows,
  validateRowData,
  withLockedTable,
} from '@/lib/table'
import { defineAuthorizedTableUseCase } from '@/lib/table/application/authorized-table-use-case'
import { resolveActiveTableContext } from '@/lib/table/application/context'
import { tableOperations } from '@/lib/table/application/operations'
import {
  resolveRowWriteProvenance,
  type TableRowProvenanceEnvelope,
} from '@/lib/table/application/row-secret-provenance'
import { assertRowCapacity, notifyTableRowUsage } from '@/lib/table/billing'
import {
  buildColumnNameById,
  buildIdByName,
  columnMatchesRef,
  filterNamesToIds,
  getColumnId,
  sortNamesToIds,
  unknownColumnNames,
} from '@/lib/table/column-keys'
import { columnTypeOf } from '@/lib/table/column-types'
import { TableQueryValidationError } from '@/lib/table/errors'
import { signalTableRowsChanged, signalTableRowsChangedByActor } from '@/lib/table/events'
import { CSV_MAX_BATCH_SIZE } from '@/lib/table/import'
import { READ_STATEMENT_TIMEOUT_MS } from '@/lib/table/planner'
import { isTablePredicate, predicateToFilter } from '@/lib/table/query-builder/converters'
import {
  validatePredicate,
  validatePredicateShape,
  validateSortSpec,
  validateStoragePredicate,
} from '@/lib/table/query-builder/validate'
import { assertCursorQueryBinding, decodeCursor } from '@/lib/table/rows/cursor'
import { loadEnrichmentDetail, loadExecutionsForRow } from '@/lib/table/rows/executions'
import {
  createExactEmptyTableRowSecretProvenance,
  createTableRowSecretProvenanceFromRegistry,
  createUnknownTableRowSecretProvenance,
  TableRowProvenanceReader,
} from '@/lib/table/rows/secret-provenance'
import type { FindRowMatch, RowWriteOptions } from '@/lib/table/rows/service'
import { replaceTableRowsWithTx } from '@/lib/table/rows/service'
import { predicateToStorage, resolveFilterSelectValues } from '@/lib/table/select-values'
import { coerceRowValues } from '@/lib/table/validation'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const logger = createLogger('TableRowsApplication')

const ROW_CHANGE_COUNTERS = ['rowsInserted', 'rowsUpdated', 'rowsDeleted'] as const

/**
 * Merges one workflow execution's repeats of a row change to a table into a
 * single audit row that keeps every row id and count.
 */
function rowChangeRollup(tableName: string): WorkspaceUseCaseAuditRollup {
  return {
    counterKeys: ROW_CHANGE_COUNTERS,
    identifierKeys: ['rowId'],
    describe: ({ entries, counters }) => {
      const changes = [
        counters.rowsInserted ? `${counters.rowsInserted} inserted` : undefined,
        counters.rowsUpdated ? `${counters.rowsUpdated} updated` : undefined,
        counters.rowsDeleted ? `${counters.rowsDeleted} deleted` : undefined,
      ].filter((change) => change !== undefined)
      return `Workflow execution changed rows in table "${tableName}" ${entries} times (${changes.join(', ') || 'no rows'})`
    },
  }
}

export class TableRowsValidationError extends OrchestrationError {
  constructor(
    message: string,
    readonly details?: unknown
  ) {
    super('validation', message)
    this.name = 'TableRowsValidationError'
  }
}

interface TableScopedInput {
  tableId: string
  assertedWorkspaceId?: string
  requestId?: string
}

/**
 * Opt-in on every read that returns whole rows.
 *
 * The projection stays byte-identical by default: the sidecar is a second query
 * and its `blockErrors` are unbounded, so a shipped caller must never start
 * paying for it. When a caller does opt in, the sidecar drain accumulates its
 * own byte budget and refuses past `TABLE_LIMITS.MAX_ROW_RUN_STATE_BYTES` — the
 * ceiling is spent inside the read rather than measured after it, so an
 * over-budget page never gets materialized in the first place.
 */
interface RunStateReadInput {
  includeRunState?: boolean
}

/**
 * The write policy `strictWrite` selects, for the row-service primitives.
 *
 * `strictWrite` means the calling surface publishes the stricter `/api/v2` write
 * contract: a row naming a column the table does not have is refused rather than
 * having that key dropped, and a value the column's type cannot coerce is
 * answered with a 400 rather than stored as `null`.
 *
 * Absent — every first-party surface, and the only behavior any of them has ever
 * had: the workspace grid, the internal `/api/table` routes, `/api/v1`, the
 * Copilot table tools, and the executor's Table block all drop the unknown key
 * and blank the uncoercible cell.
 */
function rowWriteOptions(input: { strictWrite: boolean }): RowWriteOptions {
  return input.strictWrite ? { uncoercibleValues: 'reject' } : {}
}

interface TableResult {
  table: TableDefinition
}

type TableRowsProvenance = ReturnType<TableRowProvenanceReader['exportProvenance']>

/** Provenance is read when the caller asked for it back or Chat must classify the rows. */
function createAuthorizedRowsProvenanceReader(
  principal: Principal,
  workspaceId: string,
  attributedUserId: string,
  include?: boolean
): TableRowProvenanceReader | undefined {
  return include || mustClassifyContent(principal)
    ? new TableRowProvenanceReader({ userId: attributedUserId, workspaceId })
    : undefined
}

/**
 * Admits each returned row on its own, against the classification its reader captured, and returns
 * the rows admitted. A row whose provenance is unknown is left out rather than withholding the
 * page. `written` marks the rows a committed write returns (see `admitWrittenContent`).
 */
async function deliverRows<R extends { id: string; data: RowData }>(
  principal: Principal,
  reader: TableRowProvenanceReader | undefined,
  rows: readonly R[],
  options: { written?: boolean } = {}
): Promise<R[]> {
  if (!reader || !mustClassifyContent(principal)) {
    await admitContent(principal, [])
    return [...rows]
  }
  const sources = rows.map((row) => ({
    kind: 'table-row' as const,
    id: row.id,
    provenance: reader.rowProvenance(row.id),
    view: { derived: row.data },
  }))
  const admission = await (options.written ? admitWrittenContent : admitContent)(principal, sources)
  return rows.filter((_, index) => admission.admits(sources[index]))
}

/**
 * Run-state and enrichment error text is captured from executor output. A workflow cell's errors
 * are written with each value the run resolved from a secret named, but enrichment errors and rows
 * written before that are not, and no provenance is stored with the text to tell them apart, so
 * Chat sees that an error occurred but not its text. Every other caller sees the text unchanged.
 */
const WITHHELD_ERROR_TEXT =
  'Error details are not shown to Chat: they were captured from run output, which can hold secret values.'

function withoutErrorText(execution: RowExecutionMetadata): RowExecutionMetadata {
  return {
    ...execution,
    ...(execution.error ? { error: WITHHELD_ERROR_TEXT } : {}),
    ...(execution.blockErrors
      ? {
          blockErrors: Object.fromEntries(
            Object.keys(execution.blockErrors).map((blockId) => [blockId, WITHHELD_ERROR_TEXT])
          ),
        }
      : {}),
  }
}

function runStateForReader(principal: Principal, executions: RowExecutions): RowExecutions {
  if (!mustClassifyContent(principal)) return executions
  return Object.fromEntries(
    Object.entries(executions).map(([groupId, execution]) => [groupId, withoutErrorText(execution)])
  )
}

function rowsForReader(principal: Principal, rows: TableRow[]): TableRow[] {
  if (!mustClassifyContent(principal)) return rows
  return rows.map((row) =>
    row.executions ? { ...row, executions: runStateForReader(principal, row.executions) } : row
  )
}

/** The enrichment blob is schemaless JSONB, so it is read as defensively as the v2 presenter does. */
function enrichmentDetailForReader(
  principal: Principal,
  detail: EnrichmentRunDetail | null
): EnrichmentRunDetail | null {
  const providers: unknown = detail?.providers
  if (!detail || !Array.isArray(providers) || !mustClassifyContent(principal)) return detail
  return {
    ...detail,
    providers: providers.map((provider) =>
      typeof toRecord(provider).error === 'string'
        ? { ...toRecord(provider), error: WITHHELD_ERROR_TEXT }
        : provider
    ),
  }
}

function requestId(input: TableScopedInput): string {
  return input.requestId ?? getRequestContext()?.requestId ?? generateId().slice(0, 8)
}

function actorUserId(
  principal: Parameters<typeof resolvePrincipalAttribution>[0],
  billedAccountUserId: string
): string {
  return resolvePrincipalAttribution(principal, {
    workspaceBillingOwnerUserId: billedAccountUserId,
  }).attributedUserId
}

/**
 * Refuses a wire row naming a column the table does not have, on either wire.
 * Applied only to a `strictWrite` caller — see {@link rowWriteOptions}. Shared so
 * the two keyings cannot drift in how they name the offending keys.
 *
 * The name→id remap drops unrecognised keys, so without this an insert of
 * `{"nosuchcol":"x"}` created an empty row under a 201, and a patch of
 * `{"zzz":"x"}` answered `updatedCount: 0` — indistinguishable from a predicate
 * that matched nothing, and in both cases the client is told the write
 * succeeded. Naming the offending columns is the only answer that lets a caller
 * tell a typo apart from an empty match.
 */
function assertNoUnknownColumns(unknown: string[], rowLabel?: string): void {
  if (unknown.length === 0) return
  const where = rowLabel ? `${rowLabel}: ` : ''
  throw new TableRowsValidationError(
    `${where}Unknown column${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`
  )
}

/**
 * Which column keying a write's row data arrives in.
 *
 * `'names'` — the caller publishes column **names** on its wire: `/api/v2`,
 * `/api/v1`, and the Copilot table tools, where a name is what the caller (or
 * the model) can read off a row. Names are remapped to storage ids here.
 *
 * `'ids'` — the caller already speaks stable storage column **ids**: the
 * first-party grid and the internal `/api/table` routes, which hold the schema
 * they rendered and address cells by id.
 *
 * Required so a new write surface must state which contract it publishes. The
 * name remap drops keys it does not recognise, and a storage id names no column
 * *name*, so feeding id-keyed data through the name path silently drops every
 * cell and reports the write as successful.
 *
 * Row data needs this and filters, sorts and predicates do not: their
 * translators pass an unrecognised field through unchanged (`idByName.get(key)
 * ?? key`), so they are already correct under either keying. Only the row-data
 * remap is lossy, which is why only it carries a discriminator.
 */
export type TableRowDataKeying = 'names' | 'ids'

/**
 * The id-keyed check {@link assertNoUnknownColumns} makes, applied on the same
 * `strictWrite` condition so strictness means the same thing on either wire.
 *
 * `buildColumnNameById` keys by {@link getColumnId}, so a legacy pre-backfill
 * column — which has no id and is stored under its name — is recognised rather
 * than reported unknown.
 */
function assertKnownColumnIds(data: RowData, table: TableDefinition, rowLabel?: string): void {
  assertNoUnknownColumns(
    unknownColumnNames(data, buildColumnNameById(table.schema.columns)),
    rowLabel
  )
}

/**
 * Wire keys naming no column of the table, which a lax name-keyed write drops
 * instead of refusing (see {@link rowWriteOptions}), in the order first sent.
 * Always empty for a `strictWrite` or id-keyed write, which drops nothing.
 */
interface IgnoredColumns {
  ignoredColumns: string[]
}

/**
 * Normalizes one wire row to storage keying. See {@link TableRowDataKeying}.
 *
 * Note the asymmetry a lax (non-`strictWrite`) caller sees: the name path drops
 * keys naming no column, while the id path stores what it is given. That
 * matches what each wire did before this discriminator existed, and only
 * `strictWrite` makes the two agree. The dropped keys come back as
 * `ignoredColumns`, so the caller can report them.
 */
function rowDataToStorage(
  data: RowData,
  table: TableDefinition,
  keying: TableRowDataKeying,
  strict = false
): IgnoredColumns & { data: RowData } {
  if (keying === 'ids') {
    if (strict) assertKnownColumnIds(data, table)
    return { data, ignoredColumns: [] }
  }
  const idByName = buildIdByName(table.schema)
  const ignoredColumns = unknownColumnNames(data, idByName)
  if (strict) assertNoUnknownColumns(ignoredColumns)
  return { data: rowDataNameToId(data, idByName), ignoredColumns }
}

/**
 * {@link rowDataToStorage} over a batch. Either index is built once for the
 * whole batch rather than per row — these paths run over up to
 * `MAX_BATCH_INSERT_SIZE` rows. `ignoredColumns` is every row's dropped keys,
 * each once.
 */
function rowsToStorage(
  rows: readonly RowData[],
  table: TableDefinition,
  keying: TableRowDataKeying,
  strict = false
): IgnoredColumns & { rows: RowData[] } {
  if (keying === 'ids') {
    if (!strict) return { rows: [...rows], ignoredColumns: [] }
    const nameById = buildColumnNameById(table.schema.columns)
    return {
      rows: rows.map((row, index) => {
        assertNoUnknownColumns(unknownColumnNames(row, nameById), `Row ${index + 1}`)
        return row
      }),
      ignoredColumns: [],
    }
  }
  const idByName = buildIdByName(table.schema)
  const ignoredColumns = new Set<string>()
  const storageRows = rows.map((row, index) => {
    const unknown = unknownColumnNames(row, idByName)
    if (strict) assertNoUnknownColumns(unknown, `Row ${index + 1}`)
    for (const key of unknown) ignoredColumns.add(key)
    return rowDataNameToId(row, idByName)
  })
  return { rows: storageRows, ignoredColumns: [...ignoredColumns] }
}

/**
 * Every row write must stamp a provenance sidecar, otherwise the next read
 * reports the whole page incomplete. A caller that resolves no provenance of its
 * own is an interactive (non-runtime) write, which certifies as exact-empty over
 * the storage columns it actually persists — the same stamp the internal row
 * routes resolve for an unauthenticated-envelope write.
 */
function defaultedRowSecretProvenance(
  storageData: RowData,
  provided: TableRowSecretProvenanceWrite | undefined
): TableRowSecretProvenanceWrite {
  return provided ?? createExactEmptyTableRowSecretProvenance(storageData)
}

/**
 * The stamp a single-row write should carry: resolved from the caller's envelope
 * when it handed one over, otherwise defaulted. Shared by the update and upsert
 * use cases so the envelope contract has one implementation, not two.
 */
function singleRowWriteProvenance(options: {
  principal: Principal
  workspaceId: string
  table: TableDefinition
  input: {
    dataKeying: TableRowDataKeying
    data: RowData
    secretProvenance?: TableRowSecretProvenanceWrite
    secretProvenanceEnvelope?: TableRowProvenanceEnvelope
  }
  storageData: RowData
}): TableRowSecretProvenanceWrite | undefined {
  const { principal, workspaceId, table, input, storageData } = options
  if (!input.secretProvenanceEnvelope) {
    return defaultedRowSecretProvenance(storageData, input.secretProvenance)
  }
  return resolveRowWriteProvenance({
    envelope: input.secretProvenanceEnvelope,
    principal,
    workspaceId,
    table,
    keying: input.dataKeying,
    wireRows: [input.data],
    storageRows: [storageData],
  }).stamps[0]
}

function defaultedRowsSecretProvenance(
  storageRows: RowData[],
  provided: Array<TableRowSecretProvenanceWrite | undefined> | undefined
): TableRowSecretProvenanceWrite[] {
  return storageRows.map((row, index) => defaultedRowSecretProvenance(row, provided?.[index]))
}

function requireIntegerInRange(value: number, min: number, max: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new TableRowsValidationError(`${label} must be between ${min} and ${max}`)
  }
}

export function tablePredicateNamesToFilter(
  predicate: TablePredicate,
  table: TableDefinition
): Filter {
  try {
    validatePredicateShape(predicate)
    const translated = predicateToStorage(predicate, table.schema)
    validateStoragePredicate(translated, table.schema.columns)
    return predicateToFilter(translated)
  } catch (error) {
    rethrowQueryValidation(error)
  }
}

function tableFilterToStorage(
  filter: Filter | TablePredicate,
  table: TableDefinition,
  keying: TableRowDataKeying = 'names'
): Filter {
  if (isTablePredicate(filter)) {
    if (keying === 'names') return tablePredicateNamesToFilter(filter, table)
    try {
      validatePredicateShape(filter)
      validateStoragePredicate(filter, table.schema.columns)
      return predicateToFilter(filter)
    } catch (error) {
      rethrowQueryValidation(error)
    }
  }
  if (keying === 'ids') return filter
  return resolveFilterSelectValues(
    filterNamesToIds(filter, buildIdByName(table.schema)),
    table.schema.columns
  )
}

async function throwValidationResponse(
  validation:
    | { valid: true }
    | { valid: false; response: { clone(): { json(): Promise<unknown> } } }
): Promise<void> {
  if (validation.valid) return
  const body = (await validation.response.clone().json()) as {
    error?: string
    details?: unknown
  }
  throw new TableRowsValidationError(body.error ?? 'Invalid row data', body.details)
}

/**
 * A structured row query cancelled by its own `statement_timeout`. Sorting or range-filtering on a
 * stored column reads every candidate row's full data, so on a large table the query only finishes
 * when that data happens to be cached. The fix is the caller's (narrow the query), so this is a 400
 * with an actionable message rather than an opaque 500.
 */
function rethrowReadQueryError(error: unknown, tableId: string): never {
  if (getPostgresCancellationReason(error) === 'statement_timeout') {
    logger.warn('Table read hit its statement timeout', { tableId })
    throw new TableRowsValidationError(
      `The query took longer than ${READ_STATEMENT_TIMEOUT_MS / 1000} seconds and was stopped. ` +
        'Sorting or range-filtering on a column reads every row in the table, which is too slow ' +
        'at this table size. Sort by createdAt, add an equality filter, or keep ' +
        'fewer rows (an Expiration column deletes old rows automatically).',
      { code: 'TABLE_QUERY_TIMEOUT' }
    )
  }
  rethrowQueryValidation(error)
}

function rethrowQueryValidation(error: unknown): never {
  if (error instanceof TableQueryValidationError) {
    throw new TableRowsValidationError(error.message, error.code ? { code: error.code } : undefined)
  }
  throw error
}

export interface ListTableRowsInput extends TableScopedInput, RunStateReadInput {
  limit: number
  cursor?: string
}

export interface ListTableRowsResult extends TableResult {
  rows: TableRow[]
  nextCursor: string | null
}

export const listTableRows = defineAuthorizedTableUseCase({
  operation: tableOperations.listRows,
  resolveContext: ({ input }: { input: ListTableRowsInput }) => resolveActiveTableContext(input),
  async execute({ principal, input, context }): Promise<ListTableRowsResult> {
    requireIntegerInRange(input.limit, 1, TABLE_LIMITS.MAX_QUERY_LIMIT, 'Limit')
    const readProvenance = createAuthorizedRowsProvenanceReader(
      principal,
      context.workspaceId,
      actorUserId(principal, context.billedAccountUserId)
    )
    try {
      const cursor = input.cursor ? decodeCursor(input.cursor) : undefined
      if (cursor) assertCursorQueryBinding(cursor, {})
      const result = await queryRows(
        context.table,
        {
          limit: input.limit,
          after: cursor?.after,
          offset: cursor?.offset,
          includeTotal: false,
          withExecutions: input.includeRunState ?? false,
          runStateBudgetBytes: TABLE_LIMITS.MAX_ROW_RUN_STATE_BYTES,
        },
        requestId(input),
        readProvenance
      )
      const rows = await deliverRows(principal, readProvenance, result.rows)
      return {
        table: context.table,
        rows: rowsForReader(principal, rows),
        nextCursor: result.nextCursor,
      }
    } catch (error) {
      rethrowQueryValidation(error)
    }
  },
})

export interface QueryTableRowsInput extends TableScopedInput, RunStateReadInput {
  predicate?: TablePredicate
  sort?: SortSpec
  legacyFilter?: Filter
  legacySort?: Sort
  legacyKeying?: TableRowDataKeying
  limit?: number
  offset?: number
  after?: TableRowsCursor
  cursor?: string
  columns?: string[]
  includeTotal?: boolean
  allowExpandedLimit?: boolean
  includePersistedSecretProvenance?: boolean
}

export interface QueryTableRowsResult extends TableResult {
  rows: TableRow[]
  rowCount: number
  totalCount: number | null
  limit: number
  offset: number
  nextCursor: string | null
  secretProvenance?: TableRowsProvenance
}

export const queryTableRows = defineAuthorizedTableUseCase({
  operation: tableOperations.queryRows,
  resolveContext: ({ input }: { input: QueryTableRowsInput }) => resolveActiveTableContext(input),
  async execute({ principal, input, context }): Promise<QueryTableRowsResult> {
    const readProvenance = createAuthorizedRowsProvenanceReader(
      principal,
      context.workspaceId,
      actorUserId(principal, context.billedAccountUserId),
      input.includePersistedSecretProvenance
    )
    try {
      if (input.limit !== undefined && !input.allowExpandedLimit) {
        requireIntegerInRange(input.limit, 1, TABLE_LIMITS.MAX_QUERY_LIMIT, 'Limit')
      } else if (
        input.limit !== undefined &&
        (!Number.isSafeInteger(input.limit) || input.limit < 1)
      ) {
        throw new TableRowsValidationError('Limit must be at least 1')
      }
      if (input.offset !== undefined && (!Number.isSafeInteger(input.offset) || input.offset < 0)) {
        throw new TableRowsValidationError('Offset must be 0 or greater')
      }
      let predicate = input.predicate
      if (predicate) {
        if (input.legacyKeying !== undefined) {
          validatePredicateShape(predicate)
          if (input.legacyKeying === 'names') {
            predicate = predicateToStorage(predicate, context.table.schema)
          }
          validateStoragePredicate(predicate, context.table.schema.columns)
        } else {
          validatePredicate(predicate, context.table.schema.columns)
          predicate = predicateToStorage(predicate, context.table.schema)
        }
      }
      let sortSpec = input.sort
      if (sortSpec?.length) {
        if (input.legacyKeying !== undefined) {
          if (input.legacyKeying === 'names') {
            sortSpec = sortSpecNamesToIds(sortSpec, buildIdByName(context.table.schema))
          }
        } else {
          validateSortSpec(sortSpec, context.table.schema.columns)
          sortSpec = sortSpecNamesToIds(sortSpec, buildIdByName(context.table.schema))
        }
      }
      let sort: Sort | undefined = sortSpec?.length
        ? Object.fromEntries(sortSpec.map((item) => [item.field, item.direction]))
        : undefined
      if (input.legacySort) {
        sort =
          input.legacyKeying === 'ids'
            ? input.legacySort
            : sortNamesToIds(input.legacySort, buildIdByName(context.table.schema))
      }
      const legacyFilter = input.legacyFilter
        ? tableFilterToStorage(input.legacyFilter, context.table, input.legacyKeying ?? 'names')
        : undefined
      const cursor = input.cursor ? decodeCursor(input.cursor) : undefined
      if (cursor) assertCursorQueryBinding(cursor, { sort, predicate })
      let columnIds: Set<string> | undefined
      if (input.columns?.length) {
        columnIds = new Set()
        for (const reference of input.columns) {
          const column = context.table.schema.columns.find((candidate) =>
            columnMatchesRef(candidate, reference)
          )
          if (column) columnIds.add(getColumnId(column))
        }
      }
      const result = await queryRows(
        context.table,
        {
          predicate,
          filter: legacyFilter,
          sort,
          limit: input.limit,
          after: cursor?.after ?? input.after,
          offset: cursor?.offset ?? input.offset,
          includeTotal: input.includeTotal ?? false,
          withExecutions: input.includeRunState ?? false,
          runStateBudgetBytes: TABLE_LIMITS.MAX_ROW_RUN_STATE_BYTES,
          columnIds,
        },
        requestId(input),
        readProvenance
      )
      const rows = await deliverRows(principal, readProvenance, result.rows)
      return {
        table: context.table,
        ...result,
        rowCount: isCopilotPrincipal(principal) ? rows.length : result.rowCount,
        rows: rowsForReader(principal, rows),
        ...(input.includePersistedSecretProvenance && readProvenance
          ? { secretProvenance: readProvenance.exportProvenance(rows.map((row) => row.id)) }
          : {}),
      }
    } catch (error) {
      rethrowReadQueryError(error, context.table.id)
    }
  },
})

export interface SearchTableRowsInput extends TableScopedInput {
  q: string
  predicate?: TablePredicate
  sort?: SortSpec
}

export interface SearchTableRowsResult extends TableResult {
  matches: FindRowMatch[]
  truncated: boolean
}

export const searchTableRows = defineAuthorizedTableUseCase({
  operation: tableOperations.searchRows,
  resolveContext: ({ input }: { input: SearchTableRowsInput }) => resolveActiveTableContext(input),
  async execute({ input, context }): Promise<SearchTableRowsResult> {
    try {
      if (input.q.length === 0) {
        throw new TableRowsValidationError('q must be a non-empty search string')
      }
      const filter = input.predicate
        ? tablePredicateNamesToFilter(input.predicate, context.table)
        : undefined
      let sort: Sort | undefined
      if (input.sort?.length) {
        validateSortSpec(input.sort, context.table.schema.columns)
        const translated = sortSpecNamesToIds(input.sort, buildIdByName(context.table.schema))
        sort = Object.fromEntries(translated.map((item) => [item.field, item.direction]))
      }
      const result = await findRowMatches(
        context.table,
        { q: input.q, filter, sort },
        requestId(input)
      )
      return { table: context.table, ...result }
    } catch (error) {
      rethrowQueryValidation(error)
    }
  },
})

export interface ReadTableRowInput extends TableScopedInput, RunStateReadInput {
  rowId: string
  includePersistedSecretProvenance?: boolean
}

export interface ReadTableRowResult extends TableResult {
  /** The stored row without its sidecars; run state travels separately below. */
  row: TableRowSummary
  /** Per-group run state, present only when the read asked for it. */
  runState?: RowExecutions
  secretProvenance?: TableRowsProvenance
}

export const readTableRow = defineAuthorizedTableUseCase({
  operation: tableOperations.readRow,
  resolveContext: ({ input }: { input: ReadTableRowInput }) => resolveActiveTableContext(input),
  async execute({ principal, input, context }): Promise<ReadTableRowResult> {
    const readProvenance = createAuthorizedRowsProvenanceReader(
      principal,
      context.workspaceId,
      actorUserId(principal, context.billedAccountUserId),
      input.includePersistedSecretProvenance
    )
    const row = await getRowSummaryById(
      context.tableId,
      input.rowId,
      context.workspaceId,
      readProvenance
    )
    if (!row) throw new OrchestrationError('not_found', 'Row not found')
    const runState = input.includeRunState
      ? await loadExecutionsForRow(db, input.rowId, {
          budgetBytes: TABLE_LIMITS.MAX_ROW_RUN_STATE_BYTES,
        })
      : undefined
    if ((await deliverRows(principal, readProvenance, [row])).length === 0) {
      throw new ContentRefusedError('table-row')
    }
    return {
      table: context.table,
      row,
      ...(runState ? { runState: runStateForReader(principal, runState) } : {}),
      ...(input.includePersistedSecretProvenance && readProvenance
        ? { secretProvenance: readProvenance.exportProvenance() }
        : {}),
    }
  },
})

export interface ReadTableRowEnrichmentInput extends TableScopedInput {
  rowId: string
  groupId: string
}

export interface ReadTableRowEnrichmentResult extends TableResult {
  /** The stored row, whose cells hold whatever the group's runs have written. */
  row: TableRowSummary
  /** The group asked about, resolved from the table schema. */
  group: WorkflowGroup
  /** The group's most recent run on this row, or null when it has never run. */
  runState: RowExecutionMetadata | null
  /** The enrichment cascade breakdown, or null when none was recorded. */
  detail: Awaited<ReturnType<typeof loadEnrichmentDetail>>
}

/**
 * One group's outcome on one row: its run state, the row it wrote into, and
 * the enrichment cascade breakdown — provider outcomes, cost, timing — kept off
 * the hot grid read and fetched on demand. The row id and group id are
 * validated first so an unknown id 404s instead of being indistinguishable
 * from "no run yet"; a row that exists always answers, with `runState: null`
 * when the group has never run for it.
 *
 * Shares {@link tableOperations.readRow}: this is a projection of the same row,
 * under the same role, so it is not a second semantic operation.
 */
export const readTableRowEnrichmentDetail = defineAuthorizedTableUseCase({
  operation: tableOperations.readRow,
  resolveContext: ({ input }: { input: ReadTableRowEnrichmentInput }) =>
    resolveActiveTableContext(input),
  async execute({ principal, input, context }): Promise<ReadTableRowEnrichmentResult> {
    const readProvenance = createAuthorizedRowsProvenanceReader(
      principal,
      context.workspaceId,
      actorUserId(principal, context.billedAccountUserId)
    )
    const row = await getRowSummaryById(
      context.tableId,
      input.rowId,
      context.workspaceId,
      readProvenance
    )
    if (!row) throw new OrchestrationError('not_found', 'Row not found')
    const group = (context.table.schema.workflowGroups ?? []).find(
      (candidate) => candidate.id === input.groupId
    )
    if (!group) {
      throw new OrchestrationError('not_found', 'Workflow group not found')
    }
    const [executions, detail] = await Promise.all([
      loadExecutionsForRow(db, input.rowId, { budgetBytes: TABLE_LIMITS.MAX_ROW_RUN_STATE_BYTES }),
      loadEnrichmentDetail(db, context.tableId, input.rowId, input.groupId),
    ])
    const runState = executions[input.groupId] ?? null
    if ((await deliverRows(principal, readProvenance, [row])).length === 0) {
      throw new ContentRefusedError('table-row')
    }
    return {
      table: context.table,
      row,
      group,
      runState: runState && mustClassifyContent(principal) ? withoutErrorText(runState) : runState,
      detail: enrichmentDetailForReader(principal, detail),
    }
  },
})

interface CreateSingleTableRowInput extends TableScopedInput {
  /** See {@link rowWriteOptions}. Required so a new write surface must choose. */
  strictWrite: boolean
  /** See {@link TableRowDataKeying}. Required so a new write surface must choose. */
  dataKeying: TableRowDataKeying
  kind: 'single'
  /** See {@link UpdateTableRowInput.actorClientId}. */
  actorClientId?: string
  data: RowData
  position?: number
  afterRowId?: string
  beforeRowId?: string
  secretProvenance?: TableRowSecretProvenanceWrite
  secretProvenanceEnvelope?: TableRowProvenanceEnvelope
  includePersistedSecretProvenance?: boolean
}

interface CreateBatchTableRowsInput extends TableScopedInput {
  /** See {@link rowWriteOptions}. Required so a new write surface must choose. */
  strictWrite: boolean
  /** See {@link TableRowDataKeying}. Required so a new write surface must choose. */
  dataKeying: TableRowDataKeying
  kind: 'batch'
  rows: RowData[]
  orderKeys?: string[]
  secretProvenance?: Array<TableRowSecretProvenanceWrite | undefined>
  secretProvenanceEnvelope?: TableRowProvenanceEnvelope
  includePersistedSecretProvenance?: boolean
}

export type CreateTableRowsInput = CreateSingleTableRowInput | CreateBatchTableRowsInput

export type CreateTableRowsResult =
  | (TableResult &
      IgnoredColumns & { kind: 'single'; row: TableRow; secretProvenance?: TableRowsProvenance })
  | (TableResult &
      IgnoredColumns & { kind: 'batch'; rows: TableRow[]; secretProvenance?: TableRowsProvenance })

export const createTableRows = defineAuthorizedTableUseCase({
  operation: tableOperations.createRows,
  resolveContext: ({ input }: { input: CreateTableRowsInput }) => resolveActiveTableContext(input),
  async execute({ principal, input, context }): Promise<CreateTableRowsResult> {
    const readProvenance = createAuthorizedRowsProvenanceReader(
      principal,
      context.workspaceId,
      actorUserId(principal, context.billedAccountUserId),
      input.includePersistedSecretProvenance
    )
    const userId = actorUserId(principal, context.billedAccountUserId)
    if (input.kind === 'single') {
      if (input.afterRowId && input.beforeRowId) {
        throw new TableRowsValidationError('afterRowId and beforeRowId are mutually exclusive')
      }
      if (
        input.position !== undefined &&
        (!Number.isSafeInteger(input.position) || input.position < 0)
      ) {
        throw new TableRowsValidationError('Position must be 0 or greater')
      }
      const { data, ignoredColumns } = rowDataToStorage(
        input.data,
        context.table,
        input.dataKeying,
        input.strictWrite
      )
      const secretProvenance = singleRowWriteProvenance({
        principal,
        workspaceId: context.workspaceId,
        table: context.table,
        input,
        storageData: data,
      })
      const writeOptions = { ...rowWriteOptions(input), readProvenance }
      await throwValidationResponse(
        await validateRowData({
          rowData: data,
          schema: context.table.schema,
          tableId: context.tableId,
          uncoercibleValues: writeOptions.uncoercibleValues,
        })
      )
      const row = await insertRow(
        {
          tableId: context.tableId,
          workspaceId: context.workspaceId,
          data,
          userId,
          capabilityGovernedUserId: capabilityGovernedPrincipalUserId(principal),
          position: input.position,
          afterRowId: input.afterRowId,
          beforeRowId: input.beforeRowId,
          secretProvenance,
        },
        context.table,
        requestId(input),
        writeOptions
      )
      await deliverRows(principal, readProvenance, [row], { written: true })
      return {
        kind: 'single',
        table: context.table,
        row,
        ignoredColumns,
        ...(input.includePersistedSecretProvenance && readProvenance
          ? { secretProvenance: readProvenance.exportProvenance() }
          : {}),
      }
    }
    if (input.rows.length < 1 || input.rows.length > TABLE_LIMITS.MAX_BATCH_INSERT_SIZE) {
      throw new TableRowsValidationError(
        `Batch row count must be between 1 and ${TABLE_LIMITS.MAX_BATCH_INSERT_SIZE}`
      )
    }
    if (input.secretProvenance && input.secretProvenance.length !== input.rows.length) {
      throw new TableRowsValidationError('Secret provenance must align one-to-one with rows')
    }
    if (input.orderKeys && input.orderKeys.length !== input.rows.length) {
      throw new TableRowsValidationError('orderKeys must align one-to-one with rows')
    }
    const { rows, ignoredColumns } = rowsToStorage(
      input.rows,
      context.table,
      input.dataKeying,
      input.strictWrite
    )
    const secretProvenance = input.secretProvenanceEnvelope
      ? resolveRowWriteProvenance({
          envelope: input.secretProvenanceEnvelope,
          principal,
          workspaceId: context.workspaceId,
          table: context.table,
          keying: input.dataKeying,
          wireRows: input.rows,
          storageRows: rows,
        }).stamps
      : defaultedRowsSecretProvenance(rows, input.secretProvenance)
    const batchWriteOptions = { ...rowWriteOptions(input), readProvenance }
    await throwValidationResponse(
      await validateBatchRows({
        rows,
        schema: context.table.schema,
        tableId: context.tableId,
        uncoercibleValues: batchWriteOptions.uncoercibleValues,
      })
    )
    const created = await batchInsertRows(
      {
        tableId: context.tableId,
        workspaceId: context.workspaceId,
        rows,
        userId,
        capabilityGovernedUserId: capabilityGovernedPrincipalUserId(principal),
        orderKeys: input.orderKeys,
        secretProvenance,
      },
      context.table,
      requestId(input),
      batchWriteOptions
    )
    await deliverRows(principal, readProvenance, created, { written: true })
    return {
      kind: 'batch',
      table: context.table,
      rows: created,
      ignoredColumns,
      ...(input.includePersistedSecretProvenance && readProvenance
        ? { secretProvenance: readProvenance.exportProvenance() }
        : {}),
    }
  },
  projectAudit: ({ context, result }) => {
    const inserted = result.kind === 'single' ? 1 : result.rows.length
    if (inserted === 0) return []
    return {
      action: AuditAction.TABLE_UPDATED,
      resourceType: AuditResourceType.TABLE,
      resourceId: context.tableId,
      resourceName: context.table.name,
      executionRollup: rowChangeRollup(context.table.name),
      description: `Inserted ${inserted} row(s) into table "${context.table.name}"`,
      metadata: {
        op: result.kind === 'single' ? 'insert' : 'batch_insert',
        rowsInserted: inserted,
        ...(result.kind === 'single' ? { rowId: result.row.id } : {}),
      },
    }
  },
  afterSuccess: ({ context, input, result }) => {
    // Narrowed on the input, not the result: only the single-row variant carries
    // an actor, and the two discriminants always agree.
    if (input.kind === 'single') {
      signalTableRowsChangedByActor(context.tableId, input.actorClientId)
      return
    }
    // A batch insert is not reconciled locally by the acting tab, so it must
    // refetch like every other subscriber.
    if (result.kind === 'batch' && result.rows.length > 0) signalTableRowsChanged(context.tableId)
  },
})

const MAX_REPLACE_TABLE_ROWS = 10_000

export interface ReplaceTableRowsInput extends TableScopedInput {
  /** See {@link rowWriteOptions}. Required so a new write surface must choose. */
  strictWrite: boolean
  /** See {@link TableRowDataKeying}. Required so a new write surface must choose. */
  dataKeying: TableRowDataKeying
  rows: RowData[]
  secretProvenance?: Array<TableRowSecretProvenanceWrite | undefined>
}

export interface ReplaceTableRowsResult extends TableResult, ReplaceRowsResult {}

export const replaceTableRows = defineAuthorizedTableUseCase({
  operation: tableOperations.replaceRows,
  resolveContext: ({ input }: { input: ReplaceTableRowsInput }) => resolveActiveTableContext(input),
  async execute({ principal, input, context }): Promise<ReplaceTableRowsResult> {
    if (input.rows.length > MAX_REPLACE_TABLE_ROWS) {
      throw new TableRowsValidationError(
        `Table row replacement limit exceeded: got ${input.rows.length}, max is ${MAX_REPLACE_TABLE_ROWS}`
      )
    }
    if (input.secretProvenance && input.secretProvenance.length !== input.rows.length) {
      throw new TableRowsValidationError('Secret provenance must align one-to-one with rows')
    }

    const { rows } = rowsToStorage(input.rows, context.table, input.dataKeying, input.strictWrite)
    const result = await replaceTableRowsPrimitive(
      {
        tableId: context.tableId,
        workspaceId: context.workspaceId,
        rows,
        userId: actorUserId(principal, context.billedAccountUserId),
        secretProvenance: defaultedRowsSecretProvenance(rows, input.secretProvenance),
      },
      context.table,
      requestId(input),
      rowWriteOptions(input)
    )
    return { table: context.table, ...result }
  },
  projectAudit: ({ context, result }) => {
    if (result.deletedCount === 0 && result.insertedCount === 0) return []
    return {
      action: AuditAction.TABLE_UPDATED,
      resourceType: AuditResourceType.TABLE,
      resourceId: context.tableId,
      resourceName: context.table.name,
      executionRollup: rowChangeRollup(context.table.name),
      description: `Replaced rows in table "${context.table.name}"`,
      metadata: {
        op: 'replace_rows',
        rowsDeleted: result.deletedCount,
        rowsInserted: result.insertedCount,
      },
    }
  },
  afterSuccess: ({ context, result }) => {
    if (result.deletedCount > 0 || result.insertedCount > 0) {
      signalTableRowsChanged(context.tableId)
    }
  },
})

const PROJECTED_WIRE_ROWS_LIMIT = 10_000
const PROJECTED_SECRET_COLUMN_TYPE_ERROR =
  'Tool output could not be persisted safely because a resolved secret is incompatible with the target column type.'

export class ProjectedWireRowsValidationError extends TableRowsValidationError {
  constructor(message: string) {
    super(message)
    this.name = 'ProjectedWireRowsValidationError'
  }
}

export interface ReplaceProjectedWireRowsInput extends TableScopedInput {
  sourceRows: Array<Record<string, unknown>>
  projectedRows: unknown
  secretProvenance?: {
    mode: 'resolved_output'
    registry?: ResolvedSecretTraceRegistry
  }
}

export interface ReplaceProjectedWireRowsResult extends TableResult, ReplaceRowsResult {}

function projectedRowsForTable(
  table: TableDefinition,
  sourceRows: Array<Record<string, unknown>>,
  value: unknown
): RowData[] {
  if (!Array.isArray(value) || !value.every(isPlainRecord)) {
    throw new ProjectedWireRowsValidationError('Table rows could not be persisted safely')
  }
  if (value.length !== sourceRows.length) {
    throw new ProjectedWireRowsValidationError(
      'Projected table rows must align one-to-one with source rows'
    )
  }
  if (value.length > PROJECTED_WIRE_ROWS_LIMIT) {
    throw new ProjectedWireRowsValidationError(
      `Table row replacement limit exceeded: got ${value.length}, max is ${PROJECTED_WIRE_ROWS_LIMIT}`
    )
  }

  const columnsByName = new Map(table.schema.columns.map((column) => [column.name, column]))
  for (let rowIndex = 0; rowIndex < value.length; rowIndex += 1) {
    const projected = value[rowIndex]
    for (const [name, projectedValue] of Object.entries(projected)) {
      const column = columnsByName.get(name)
      if (!column || isDeepStrictEqual(sourceRows[rowIndex]?.[name], projectedValue)) continue
      const type = columnTypeOf(column).id
      if (type !== 'string' && type !== 'json') {
        throw new ProjectedWireRowsValidationError(PROJECTED_SECRET_COLUMN_TYPE_ERROR)
      }
    }

    if (!Object.keys(projected).some((name) => columnsByName.has(name))) {
      throw new ProjectedWireRowsValidationError(
        `Row ${rowIndex + 1} has no keys matching columns on table "${table.name}" (columns: ${table.schema.columns.map((column) => column.name).join(', ')})`
      )
    }
  }

  const idByName = buildIdByName(table.schema)
  return value.map((row) => rowDataNameToId(row as RowData, idByName))
}

function projectedRowsSecretProvenance(
  rows: RowData[],
  workspaceId: string,
  policy: ReplaceProjectedWireRowsInput['secretProvenance']
): TableRowSecretProvenanceWrite[] {
  if (!policy) return rows.map(createExactEmptyTableRowSecretProvenance)
  const registry = policy.registry
  if (!registry) return rows.map(createUnknownTableRowSecretProvenance)

  const destinationScope = {
    workspaceId,
  }
  return rows.map((row) => {
    const provenance = createTableRowSecretProvenanceFromRegistry(row, registry)
    if (!provenance.complete) return createUnknownTableRowSecretProvenance()
    const compatible = Object.values(provenance.columns).every(
      (columnProvenance) =>
        columnProvenance.entries.length === 0 ||
        isPrivateSecretProvenanceScopeCompatible(columnProvenance.scope, destinationScope)
    )
    return compatible ? provenance : createUnknownTableRowSecretProvenance()
  })
}

/**
 * Atomically validates name-keyed projected rows against the locked schema and
 * replaces the table.
 *
 * Deliberately carries no {@link TableRowDataKeying}: unlike the six generic
 * write use cases this one is not surface-agnostic. Its resolved-secret gate and
 * its "row matches no column" check both compare by `column.name` (see
 * {@link projectedRowsForTable}), and its only caller is Copilot's
 * `Function.execute` output — keys a model can only have written as names.
 */
export const replaceProjectedWireRows = defineAuthorizedTableUseCase({
  operation: tableOperations.replaceRows,
  resolveContext: ({ input }: { input: ReplaceProjectedWireRowsInput }) =>
    resolveActiveTableContext(input),
  async execute({ principal, input, context }): Promise<ReplaceProjectedWireRowsResult> {
    if (input.sourceRows.length > PROJECTED_WIRE_ROWS_LIMIT) {
      throw new ProjectedWireRowsValidationError(
        `Table row replacement limit exceeded: got ${input.sourceRows.length}, max is ${PROJECTED_WIRE_ROWS_LIMIT}`
      )
    }
    const rowLimit = await assertRowCapacity({
      workspaceId: context.workspaceId,
      currentRowCount: 0,
      addedRows: input.sourceRows.length,
    })
    const result = await withLockedTable(
      context.tableId,
      async (table, trx) => {
        const rows = projectedRowsForTable(table, input.sourceRows, input.projectedRows)
        const provenanceRows = rows.map((row) => {
          const persistedRow = { ...row }
          coerceRowValues(persistedRow, table.schema)
          return persistedRow
        })
        const replacement = await replaceTableRowsWithTx(
          trx,
          {
            tableId: table.id,
            workspaceId: table.workspaceId,
            rows,
            userId: actorUserId(principal, context.billedAccountUserId),
            secretProvenance: projectedRowsSecretProvenance(
              provenanceRows,
              context.workspaceId,
              input.secretProvenance
            ),
          },
          table,
          requestId(input)
        )
        return { table, ...replacement }
      },
      { expectedWorkspaceId: context.workspaceId }
    )
    notifyTableRowUsage({
      workspaceId: context.workspaceId,
      currentRowCount: 0,
      addedRows: result.insertedCount,
      limit: rowLimit,
    })
    return result
  },
  projectAudit({ result }) {
    if (result.deletedCount === 0 && result.insertedCount === 0) return []
    return {
      action: AuditAction.TABLE_UPDATED,
      resourceType: AuditResourceType.TABLE,
      resourceId: result.table.id,
      resourceName: result.table.name,
      executionRollup: rowChangeRollup(result.table.name),
      description: `Replaced rows in table "${result.table.name}"`,
      metadata: {
        op: 'replace_projected_rows',
        rowsDeleted: result.deletedCount,
        rowsInserted: result.insertedCount,
      },
    }
  },
  afterSuccess({ context, result }) {
    if (result.deletedCount > 0 || result.insertedCount > 0) {
      signalTableRowsChanged(context.tableId)
    }
  },
})

export interface UpdateTableRowInput extends TableScopedInput {
  /** See {@link rowWriteOptions}. Required so a new write surface must choose. */
  strictWrite: boolean
  /** See {@link TableRowDataKeying}. Required so a new write surface must choose. */
  dataKeying: TableRowDataKeying
  rowId: string
  data: RowData
  secretProvenance?: TableRowSecretProvenanceWrite
  /**
   * Private provenance envelope as it arrived on the wire, resolved here against
   * the canonical schema. Mutually exclusive with {@link secretProvenance}: a
   * surface either resolves its own stamp or hands over the envelope for this
   * use case to resolve, never both.
   */
  secretProvenanceEnvelope?: TableRowProvenanceEnvelope
  includePersistedSecretProvenance?: boolean
  /**
   * Tab that caused this write, when the calling surface knows it. Lets that tab
   * skip refetching its own write — see {@link signalTableRowsChangedByActor},
   * whose soundness condition is that the caller's hook reconciles the write
   * locally across every cached rows query. Only the single-row paths accept
   * one: a batch or filter-scoped write genuinely needs the acting tab to
   * refetch. Absent by default, which broadcasts to every subscriber as before.
   */
  actorClientId?: string
}

export interface UpdateTableRowResult extends TableResult, IgnoredColumns {
  row: TableRow
  changed: boolean
  secretProvenance?: TableRowsProvenance
}

export const updateTableRow = defineAuthorizedTableUseCase({
  operation: tableOperations.updateRow,
  resolveContext: ({ input }: { input: UpdateTableRowInput }) => resolveActiveTableContext(input),
  async execute({ principal, input, context }): Promise<UpdateTableRowResult> {
    const readProvenance = createAuthorizedRowsProvenanceReader(
      principal,
      context.workspaceId,
      actorUserId(principal, context.billedAccountUserId),
      input.includePersistedSecretProvenance
    )
    const { data, ignoredColumns } = rowDataToStorage(
      input.data,
      context.table,
      input.dataKeying,
      input.strictWrite
    )
    const secretProvenance = singleRowWriteProvenance({
      principal,
      workspaceId: context.workspaceId,
      table: context.table,
      input,
      storageData: data,
    })
    const row = await updateRow(
      {
        tableId: context.tableId,
        workspaceId: context.workspaceId,
        rowId: input.rowId,
        data,
        actorUserId: actorUserId(principal, context.billedAccountUserId),
        capabilityGovernedUserId: capabilityGovernedPrincipalUserId(principal),
        secretProvenance,
      },
      context.table,
      requestId(input),
      { ...rowWriteOptions(input), readProvenance }
    )
    if (!row) throw new Error('Unconditional table row update was rejected')
    await deliverRows(principal, readProvenance, [row], { written: true })
    return {
      table: context.table,
      row,
      changed: Object.keys(data).length > 0,
      ignoredColumns,
      ...(input.includePersistedSecretProvenance && readProvenance
        ? { secretProvenance: readProvenance.exportProvenance() }
        : {}),
    }
  },
  projectAudit: ({ context, result }) => {
    if (!result.changed) return []
    return {
      action: AuditAction.TABLE_UPDATED,
      resourceType: AuditResourceType.TABLE,
      resourceId: context.tableId,
      resourceName: context.table.name,
      executionRollup: rowChangeRollup(context.table.name),
      description: `Updated a row in table "${context.table.name}"`,
      metadata: { op: 'update', rowId: result.row.id, rowsUpdated: 1 },
    }
  },
  afterSuccess: ({ context, input, result }) => {
    if (result.changed) signalTableRowsChangedByActor(context.tableId, input.actorClientId)
  },
})

export interface UpdateTableRowsInput extends TableScopedInput {
  /** See {@link rowWriteOptions}. Required so a new write surface must choose. */
  strictWrite: boolean
  /** See {@link TableRowDataKeying}. Required so a new write surface must choose. */
  dataKeying: TableRowDataKeying
  filter: TablePredicate | Filter
  filterKeying?: TableRowDataKeying
  data: RowData
  limit?: number
  secretProvenance?: TableRowSecretProvenanceWrite
  secretProvenanceEnvelope?: TableRowProvenanceEnvelope
}

export interface UpdateTableRowsResult extends TableResult, BulkOperationResult, IgnoredColumns {}

export const updateTableRows = defineAuthorizedTableUseCase({
  operation: tableOperations.updateRows,
  resolveContext: ({ input }: { input: UpdateTableRowsInput }) => resolveActiveTableContext(input),
  async execute({ principal, input, context }): Promise<UpdateTableRowsResult> {
    try {
      if (input.limit !== undefined) {
        requireIntegerInRange(input.limit, 1, TABLE_LIMITS.MAX_BULK_OPERATION_SIZE, 'Limit')
      }
      const { data, ignoredColumns } = rowDataToStorage(
        input.data,
        context.table,
        input.dataKeying,
        input.strictWrite
      )
      const secretProvenance = singleRowWriteProvenance({
        principal,
        workspaceId: context.workspaceId,
        table: context.table,
        input,
        storageData: data,
      })
      const filter = tableFilterToStorage(
        input.filter,
        context.table,
        input.filterKeying ?? 'names'
      )
      const result = await updateRowsByFilter(
        context.table,
        {
          filter,
          data,
          limit: input.limit,
          actorUserId: actorUserId(principal, context.billedAccountUserId),
          capabilityGovernedUserId: capabilityGovernedPrincipalUserId(principal),
          secretProvenance,
        },
        requestId(input),
        rowWriteOptions(input)
      )
      return { table: context.table, ...result, ignoredColumns }
    } catch (error) {
      rethrowQueryValidation(error)
    }
  },
  projectAudit: ({ context, result }) => {
    if (result.affectedCount === 0) return []
    return {
      action: AuditAction.TABLE_UPDATED,
      resourceType: AuditResourceType.TABLE,
      resourceId: context.tableId,
      resourceName: context.table.name,
      executionRollup: rowChangeRollup(context.table.name),
      description: `Updated ${result.affectedCount} row(s) in table "${context.table.name}"`,
      metadata: { op: 'update_by_filter', rowsUpdated: result.affectedCount },
    }
  },
  afterSuccess: ({ context, result }) => {
    if (result.affectedCount > 0) signalTableRowsChanged(context.tableId)
  },
})

export interface BatchUpdateTableRowsInput extends TableScopedInput {
  /** See {@link rowWriteOptions}. Required so a new write surface must choose. */
  strictWrite: boolean
  /** See {@link TableRowDataKeying}. Required so a new write surface must choose. */
  dataKeying: TableRowDataKeying
  /** One merge patch per row. A row identifier may appear at most once. */
  updates: readonly { rowId: string; data: RowData }[]
  secretProvenanceEnvelope?: TableRowProvenanceEnvelope
}

export interface BatchUpdateTableRowsResult extends TableResult, BulkOperationResult {}

/**
 * Heterogeneous batch row update: a distinct merge patch per row, committed as
 * one authorized operation.
 *
 * The sibling {@link updateTableRows} applies ONE patch to every row a
 * predicate matches, so N different writes are N requests through it. This is
 * the surface-neutral home of the behavior Copilot's batch tool and the public
 * `POST /rows/bulk-update` both need: identical business semantics, so one
 * semantic operation ({@link tableOperations.updateRows}) and one use case.
 *
 * Membership is atomic. `batchUpdateRows` refuses the whole batch when a
 * `rowId` names no row in the table, which reaches the wire as a `400` listing
 * the missing ids — a caller that sent explicit identifiers is better served by
 * a refusal it can retry than by a partial commit it has to reconcile.
 *
 * The upper `CSV_MAX_BATCH_SIZE` bound is a BACKSTOP NO CURRENT SURFACE
 * REACHES, and is set to the loosest surface's ceiling on purpose so it can
 * never contradict one. Every caller is stopped earlier, by its own ceiling:
 * the internal and v2 contracts cap `updates` at
 * `TABLE_LIMITS.MAX_BULK_OPERATION_SIZE` (1000) and answer a `400` naming that
 * number, and the Copilot tool — which parses no contract — refuses past
 * `CSV_MAX_BATCH_SIZE` (5000) with a message the model can act on. The two
 * surfaces legitimately differ; what matters is that each caller sees the bound
 * that actually applies to it. This one exists for a future caller that arrives
 * with neither guard, so do not tighten it to one surface's number — that would
 * make the other surface's accepted batches start failing here.
 */
export const batchUpdateTableRows = defineAuthorizedTableUseCase({
  operation: tableOperations.updateRows,
  resolveContext: ({ input }: { input: BatchUpdateTableRowsInput }) =>
    resolveActiveTableContext(input),
  async execute({ principal, input, context }): Promise<BatchUpdateTableRowsResult> {
    if (input.updates.length < 1 || input.updates.length > CSV_MAX_BATCH_SIZE) {
      throw new OrchestrationError(
        'validation',
        `Batch update count must be between 1 and ${CSV_MAX_BATCH_SIZE}`
      )
    }
    const { rows: storageData } = rowsToStorage(
      input.updates.map((update) => update.data),
      context.table,
      input.dataKeying,
      input.strictWrite
    )
    const updates = input.updates.map((update, index) => ({
      rowId: update.rowId,
      data: storageData[index],
    }))
    const secretProvenance = input.secretProvenanceEnvelope
      ? resolveRowWriteProvenance({
          envelope: input.secretProvenanceEnvelope,
          principal,
          workspaceId: context.workspaceId,
          table: context.table,
          keying: input.dataKeying,
          wireRows: input.updates.map((update) => update.data),
          storageRows: storageData,
        }).stamps
      : storageData.map(createExactEmptyTableRowSecretProvenance)
    const result = await batchUpdateRows(
      {
        tableId: context.tableId,
        updates,
        workspaceId: context.workspaceId,
        actorUserId: actorUserId(principal, context.billedAccountUserId),
        capabilityGovernedUserId: capabilityGovernedPrincipalUserId(principal),
        secretProvenanceByRowId: Object.fromEntries(
          updates.flatMap((update, index) => {
            const stamp = secretProvenance[index]
            return stamp ? [[update.rowId, stamp]] : []
          })
        ),
      },
      context.table,
      requestId(input)
    )
    return { table: context.table, ...result }
  },
  projectAudit({ context, result }) {
    if (result.affectedCount === 0) return []
    return {
      action: AuditAction.TABLE_UPDATED,
      resourceType: AuditResourceType.TABLE,
      resourceId: context.tableId,
      resourceName: context.table.name,
      executionRollup: rowChangeRollup(context.table.name),
      description: `Updated ${result.affectedCount} row(s) in table "${context.table.name}"`,
      metadata: { op: 'batch_update', rowsUpdated: result.affectedCount },
    }
  },
  afterSuccess({ context, result }) {
    if (result.affectedCount > 0) signalTableRowsChanged(context.tableId)
  },
})

export interface DeleteTableRowInput extends TableScopedInput {
  rowId: string
  /** See {@link UpdateTableRowInput.actorClientId}. */
  actorClientId?: string
}

export interface DeleteTableRowResult extends TableResult {
  deletedRowId: string
}

export const deleteTableRow = defineAuthorizedTableUseCase({
  operation: tableOperations.deleteRow,
  resolveContext: ({ input }: { input: DeleteTableRowInput }) => resolveActiveTableContext(input),
  async execute({ input, context }): Promise<DeleteTableRowResult> {
    await deleteRow(context.table, input.rowId, requestId(input))
    return { table: context.table, deletedRowId: input.rowId }
  },
  projectAudit: ({ context, result }) => ({
    action: AuditAction.TABLE_UPDATED,
    resourceType: AuditResourceType.TABLE,
    resourceId: context.tableId,
    resourceName: context.table.name,
    executionRollup: rowChangeRollup(context.table.name),
    description: `Deleted a row from table "${context.table.name}"`,
    metadata: { op: 'delete', rowId: result.deletedRowId, rowsDeleted: 1 },
  }),
  afterSuccess: ({ context, input }) =>
    signalTableRowsChangedByActor(context.tableId, input.actorClientId),
})

export type DeleteTableRowsInput = TableScopedInput &
  (
    | { kind: 'ids'; rowIds: string[] }
    | {
        kind: 'filter'
        filter: TablePredicate | Filter
        filterKeying?: TableRowDataKeying
        limit?: number
      }
  )

export type DeleteTableRowsResult = TableResult &
  (({ kind: 'ids' } & BulkDeleteByIdsResult) | ({ kind: 'filter' } & BulkOperationResult))

export const deleteTableRows = defineAuthorizedTableUseCase({
  operation: tableOperations.deleteRows,
  resolveContext: ({ input }: { input: DeleteTableRowsInput }) => resolveActiveTableContext(input),
  async execute({ input, context }): Promise<DeleteTableRowsResult> {
    try {
      if (input.kind === 'ids') {
        if (input.rowIds.length < 1 || input.rowIds.length > TABLE_LIMITS.MAX_BULK_OPERATION_SIZE) {
          throw new TableRowsValidationError(
            `Row ID count must be between 1 and ${TABLE_LIMITS.MAX_BULK_OPERATION_SIZE}`
          )
        }
        const result = await deleteRowsByIds(
          context.table,
          {
            tableId: context.tableId,
            workspaceId: context.workspaceId,
            rowIds: input.rowIds,
          },
          requestId(input)
        )
        return { kind: 'ids', table: context.table, ...result }
      }
      if (input.limit !== undefined) {
        requireIntegerInRange(input.limit, 1, TABLE_LIMITS.MAX_BULK_OPERATION_SIZE, 'Limit')
      }
      const filter = tableFilterToStorage(
        input.filter,
        context.table,
        input.filterKeying ?? 'names'
      )
      const result = await deleteRowsByFilter(
        context.table,
        {
          filter,
          limit: input.limit,
        },
        requestId(input)
      )
      return { kind: 'filter', table: context.table, ...result }
    } catch (error) {
      rethrowQueryValidation(error)
    }
  },
  projectAudit: ({ result }) => {
    const affected = result.kind === 'ids' ? result.deletedCount : result.affectedCount
    if (affected === 0) return []
    return {
      action: AuditAction.TABLE_UPDATED,
      resourceType: AuditResourceType.TABLE,
      resourceId: result.table.id,
      resourceName: result.table.name,
      executionRollup: rowChangeRollup(result.table.name),
      description: `Deleted ${affected} row(s) from table "${result.table.name}"`,
      metadata: {
        op: 'bulk_delete',
        rowsDeleted: affected,
      },
    }
  },
  afterSuccess: ({ context, result }) => {
    const affected = result.kind === 'ids' ? result.deletedCount : result.affectedCount
    if (affected > 0) signalTableRowsChanged(context.tableId)
  },
})

export interface UpsertTableRowInput extends TableScopedInput {
  /** See {@link rowWriteOptions}. Required so a new write surface must choose. */
  strictWrite: boolean
  /** See {@link TableRowDataKeying}. Required so a new write surface must choose. */
  dataKeying: TableRowDataKeying
  data: RowData
  conflictTarget?: string
  secretProvenance?: TableRowSecretProvenanceWrite
  /** See {@link UpdateTableRowInput.secretProvenanceEnvelope}. */
  secretProvenanceEnvelope?: TableRowProvenanceEnvelope
  includePersistedSecretProvenance?: boolean
}

export interface UpsertTableRowResult extends TableResult, IgnoredColumns {
  /** Without the executions sidecar — see {@link UpsertResult.row}. */
  row: TableRowSummary
  operation: 'insert' | 'update'
  secretProvenance?: TableRowsProvenance
}

export const upsertTableRow = defineAuthorizedTableUseCase({
  operation: tableOperations.upsertRow,
  resolveContext: ({ input }: { input: UpsertTableRowInput }) => resolveActiveTableContext(input),
  async execute({ principal, input, context }): Promise<UpsertTableRowResult> {
    const readProvenance = createAuthorizedRowsProvenanceReader(
      principal,
      context.workspaceId,
      actorUserId(principal, context.billedAccountUserId),
      input.includePersistedSecretProvenance
    )
    // An id-keyed caller already names the storage column; only a name-keyed
    // one needs the lookup, and its miss falls through as before.
    const conflictTarget =
      input.conflictTarget && input.dataKeying !== 'ids'
        ? (buildIdByName(context.table.schema).get(input.conflictTarget) ?? input.conflictTarget)
        : input.conflictTarget
    const { data, ignoredColumns } = rowDataToStorage(
      input.data,
      context.table,
      input.dataKeying,
      input.strictWrite
    )
    const secretProvenance = singleRowWriteProvenance({
      principal,
      workspaceId: context.workspaceId,
      table: context.table,
      input,
      storageData: data,
    })
    const result = await upsertRow(
      {
        tableId: context.tableId,
        workspaceId: context.workspaceId,
        data,
        conflictTarget,
        userId: actorUserId(principal, context.billedAccountUserId),
        capabilityGovernedUserId: capabilityGovernedPrincipalUserId(principal),
        secretProvenance,
      },
      context.table,
      requestId(input),
      { ...rowWriteOptions(input), readProvenance }
    )
    await deliverRows(principal, readProvenance, [result.row], { written: true })
    return {
      table: context.table,
      row: result.row,
      operation: result.operation,
      ignoredColumns,
      ...(input.includePersistedSecretProvenance && readProvenance
        ? { secretProvenance: readProvenance.exportProvenance() }
        : {}),
    }
  },
  projectAudit: ({ context, result }) => ({
    action: AuditAction.TABLE_UPDATED,
    resourceType: AuditResourceType.TABLE,
    resourceId: context.tableId,
    resourceName: context.table.name,
    executionRollup: rowChangeRollup(context.table.name),
    description: `${result.operation === 'insert' ? 'Inserted' : 'Updated'} a row in table "${context.table.name}"`,
    metadata: {
      op: 'upsert',
      upsertOperation: result.operation,
      rowId: result.row.id,
      ...(result.operation === 'insert' ? { rowsInserted: 1 } : { rowsUpdated: 1 }),
    },
  }),
  afterSuccess: ({ context }) => signalTableRowsChanged(context.tableId),
})
