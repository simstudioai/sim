import { tableRowExecutions, userTableRows } from '@sim/db/schema'
import { dbChainMockFns, queueTableRows, resetDbChainMock } from '@sim/testing'
import { tableBillingMock, tableBillingMockFns } from '@sim/testing/mocks/table-billing.mock'
import { tableRowsLiveSchemaMock } from '@sim/testing/mocks/table-rows-live-schema.mock'
import { tableTriggerMock } from '@sim/testing/mocks/table-trigger.mock'
import { tableWorkflowColumnsMock } from '@sim/testing/mocks/table-workflow-columns.mock'
import { sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { batchUpdateRows, replaceTableRows, updateRow, upsertRow } from '@/lib/table/rows/service'
import type { TableDefinition } from '@/lib/table/types'
import { checkUniqueConstraintsDb, getUniqueColumns } from '@/lib/table/validation'

tableBillingMockFns.mockAssertRowCapacity.mockResolvedValue(1_000_000)
tableBillingMockFns.mockGetMaxRowsPerTable.mockResolvedValue(1_000_000)
tableBillingMockFns.mockWouldExceedRowLimit.mockReturnValue(false)

// Capacity is exercised in billing.test.ts; here it's a no-op so the timeout-scaling
// suites can use large synthetic row counts without tripping the plan limit.
vi.mock('@/lib/table/billing', () => tableBillingMock)

vi.mock('@/lib/table/rows/live-schema', () => tableRowsLiveSchemaMock)

// A write fires table triggers and workflow columns without awaiting them; the real modules load
// more of the app in the background after the test has finished.
vi.mock('@/lib/table/trigger', () => tableTriggerMock)

vi.mock('@/lib/table/workflow-columns', () => tableWorkflowColumnsMock)

vi.mock('@/lib/table/validation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/table/validation')>()
  return {
    cellOf: actual.cellOf,
    uniqueValueKey: actual.uniqueValueKey,
    validateRowSize: vi.fn(() => ({ valid: true, errors: [] })),
    validateRowAgainstSchema: vi.fn(() => ({ valid: true, errors: [] })),
    coerceRowToSchema: vi.fn(() => ({ valid: true, errors: [] })),
    coerceRowValues: vi.fn(),
    validateTableName: vi.fn(() => ({ valid: true, errors: [] })),
    validateTableSchema: vi.fn(() => ({ valid: true, errors: [] })),
    getUniqueColumns: vi.fn(() => []),
    checkUniqueConstraintsDb: vi.fn(async () => ({ valid: true, errors: [] })),
    checkBatchUniqueConstraintsDb: vi.fn(async () => ({ valid: true, errors: [] })),
  }
})

/**
 * Inspects the queued `trx.execute(...)` calls for SQL containing `substring`.
 * Works with both `sql\`...\`` (produces `{ strings, values }`) and `sql.raw(...)`
 * (produces `{ rawSql }`) from the global drizzle mock.
 */
function findExecutedSqlContaining(substring: string): boolean {
  return dbChainMockFns.execute.mock.calls.some(([arg]) => {
    if (!arg || typeof arg !== 'object') return false
    const a = arg as Record<string, unknown>
    if (Array.isArray(a.strings)) {
      return (a.strings as string[]).some((s) => typeof s === 'string' && s.includes(substring))
    }
    if (typeof a.rawSql === 'string') {
      return (a.rawSql as string).includes(substring)
    }
    return false
  })
}

/**
 * The `data` payload of the last `.set(...)` row write. `updateRow` always writes a JSONB merge
 * (`data = data || {changed}::jsonb`), so this is a `sql` fragment exposing `{ strings, values }`.
 */
function lastSetDataSql(): { strings?: string[]; values?: unknown[] } | undefined {
  const payload = dbChainMockFns.set.mock.calls.at(-1)?.[0] as
    { data?: { strings?: string[]; values?: unknown[] } } | undefined
  return payload?.data
}

const EXISTING_ROW = {
  id: 'row-1',
  tableId: 'tbl-1',
  workspaceId: 'ws-1',
  data: { name: 'Alice', age: 30 },
  position: 1,
  createdAt: new Date('2024-01-01'),
  updatedAt: new Date('2024-01-01'),
}
const PERSISTED_UPDATED_AT = new Date('2024-01-01T00:00:00.001Z')

const TABLE: TableDefinition = {
  id: 'tbl-1',
  name: 'People',
  description: null,
  schema: {
    columns: [
      { name: 'name', type: 'string' },
      { name: 'age', type: 'number' },
    ],
  },
  metadata: null,
  rowCount: 0,
  maxRows: 1000,
  workspaceId: 'ws-1',
  createdBy: 'user-1',
  locks: { schemaLocked: false, insertLocked: false, updateLocked: false, deleteLocked: false },
  archivedAt: null,
  createdAt: new Date('2024-01-01'),
  updatedAt: new Date('2024-01-01'),
}

describe('updateRow — partial merge', () => {
  beforeEach(() => {
    resetDbChainMock()
    dbChainMockFns.limit.mockResolvedValue([EXISTING_ROW])
    dbChainMockFns.returning.mockResolvedValue([
      { id: EXISTING_ROW.id, updatedAt: PERSISTED_UPDATED_AT },
    ])
  })

  it('preserves columns not included in the partial update', async () => {
    dbChainMockFns.returning.mockResolvedValueOnce([
      { ...EXISTING_ROW, data: { name: 'Alice', age: 31 }, updatedAt: PERSISTED_UPDATED_AT },
    ])
    const result = await updateRow(
      {
        secretProvenance: undefined,
        capabilityGovernedUserId: null,
        capabilityGovernedHoldsGrants: false,
        tableId: 'tbl-1',
        rowId: 'row-1',
        data: { age: 31 },
        workspaceId: 'ws-1',
      },
      TABLE,
      'req-1'
    )

    // The returned row is the full merge…
    expect(result.data).toEqual({ name: 'Alice', age: 31 })
    expect(result.updatedAt).toEqual(PERSISTED_UPDATED_AT)
    // …but the WRITE is a JSONB merge of only the changed cell (`data = data || {age:31}`), so the
    // unchanged `name` column is never re-written — that's what keeps concurrent edits to different
    // cells of the same row from clobbering each other.
    const data = lastSetDataSql()
    expect(data?.strings?.join('')).toContain(' || ')
    expect(data?.values).toContain(JSON.stringify({ age: 31 }))
    expect(data?.values).not.toContain(JSON.stringify({ name: 'Alice', age: 31 }))
  })

  it('blanks an uncoercible cell for a first-party caller, as it always has', async () => {
    const { coerceRowToSchema } = await import('@/lib/table/validation')
    await updateRow(
      {
        secretProvenance: undefined,
        capabilityGovernedUserId: null,
        capabilityGovernedHoldsGrants: false,
        tableId: 'tbl-1',
        rowId: 'row-1',
        data: { age: 31 },
        workspaceId: 'ws-1',
      },
      TABLE,
      'req-1'
    )

    expect(coerceRowToSchema).toHaveBeenCalledWith(
      { name: 'Alice', age: 31 },
      TABLE.schema,
      undefined,
      ['age']
    )
  })

  it('holds only the patched keys to the strict policy a v2 caller opts into', async () => {
    // The merged row carries cells this request never sent. A legacy value in one
    // of them belongs to an earlier write and must not decide this one.
    const { coerceRowToSchema } = await import('@/lib/table/validation')
    await updateRow(
      {
        secretProvenance: undefined,
        capabilityGovernedUserId: null,
        capabilityGovernedHoldsGrants: false,
        tableId: 'tbl-1',
        rowId: 'row-1',
        data: { age: 31 },
        workspaceId: 'ws-1',
      },
      TABLE,
      'req-1',
      { uncoercibleValues: 'reject' }
    )

    expect(coerceRowToSchema).toHaveBeenCalledWith(
      { name: 'Alice', age: 31 },
      TABLE.schema,
      'reject',
      ['age']
    )
  })
})

describe('upsertRow — conflict target', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    resetDbChainMock()
    vi.mocked(getUniqueColumns).mockReturnValue([])
  })

  it('upsertRow names the conflict column the caller does, not its storage id', async () => {
    const table: TableDefinition = {
      ...TABLE,
      schema: {
        columns: [
          { id: 'col_9934c202', name: 'email', type: 'string' },
          { id: 'col_2f1a', name: 'slug', type: 'string', unique: true },
        ],
      },
    }
    vi.mocked(getUniqueColumns).mockReturnValue([
      { id: 'col_2f1a', name: 'slug', type: 'string', unique: true },
    ])

    await expect(
      upsertRow(
        {
          secretProvenance: undefined,
          capabilityGovernedUserId: null,
          capabilityGovernedHoldsGrants: false,
          tableId: 'tbl-1',
          workspaceId: 'ws-1',
          data: { col_9934c202: 'a@b.test' },
          conflictTarget: 'col_9934c202',
        },
        table,
        'req-1'
      )
    ).rejects.toThrow('Column "email" is not a unique column. Available unique columns: slug')
  })
})

describe('mutation paths — SET LOCAL timeouts', () => {
  beforeEach(() => {
    resetDbChainMock()
    dbChainMockFns.execute.mockResolvedValue([{ count: 0 }])
  })

  it('replaceTableRows acquires the per-table advisory lock to serialize concurrent replaces', async () => {
    await replaceTableRows(
      { tableId: 'tbl-1', workspaceId: 'ws-1', rows: [{ name: 'a' }] },
      { ...TABLE, rowCount: 5 },
      'req-1'
    )

    expect(findExecutedSqlContaining('pg_advisory_xact_lock')).toBe(true)
    expect(findExecutedSqlContaining('hashtextextended')).toBe(true)
  })
})

describe('batchUpdateRows — per-row partial merge', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('writes each row as a JSONB merge of only its changed cells', async () => {
    queueTableRows(userTableRows, [
      { id: 'row-1', data: { name: 'Alice', age: 30 } },
      { id: 'row-2', data: { name: 'Carol', age: 40 } },
    ])
    queueTableRows(tableRowExecutions, []) // loadExecutionsByRow → no sidecar rows

    await batchUpdateRows(
      {
        capabilityGovernedUserId: null,
        capabilityGovernedHoldsGrants: false,
        tableId: 'tbl-1',
        workspaceId: 'ws-1',
        updates: [
          { rowId: 'row-1', data: { age: 31 } },
          { rowId: 'row-2', data: { name: 'Dave' } },
        ],
      },
      TABLE,
      'req-1'
    )

    // The batch writes `data || patch` per row, each patch carrying ONLY that row's changed cells —
    // so a batch edit can't clobber a concurrent edit to another cell of the same row.
    const fragments = vi
      .mocked(sql)
      .mock.calls.map(([strings, ...values]) => ({ text: strings.join('?'), values }))
    expect(fragments.some((fragment) => fragment.text.includes(' || target.patch'))).toBe(true)
    const statement = fragments.find((fragment) => fragment.text.includes('jsonb_to_recordset'))
    const rows = statement?.values.find(
      (value): value is string => typeof value === 'string' && value.startsWith('[')
    )
    expect(JSON.parse(rows ?? 'null')).toEqual([
      { id: 'row-1', patch: { age: 31 } },
      { id: 'row-2', patch: { name: 'Dave' } },
    ])
  })
})

/**
 * The uniqueness probe opens its own transaction and queries once per unique
 * column, so on a table that has any unique column it used to cost several
 * round trips on every edit — including edits nowhere near one. It is now
 * scoped to the columns the patch actually writes.
 *
 * The safety argument is that a merge cannot newly violate uniqueness on a
 * column it leaves alone: that value is the one already stored, and it
 * satisfied the constraint when it was written.
 *
 * The one case that does not cover is a unique constraint added to a column
 * that already held duplicates — such a row is no longer blocked from edits
 * elsewhere in it, which is the intended outcome.
 */
describe('updateRow — uniqueness probe scoping', () => {
  beforeEach(() => {
    resetDbChainMock()
    // The common case: one unique column. The two tests that need a different
    // shape override this.
    vi.mocked(getUniqueColumns).mockReturnValue([{ name: 'name', type: 'string', unique: true }])
    dbChainMockFns.limit.mockResolvedValue([EXISTING_ROW])
    dbChainMockFns.returning.mockResolvedValue([
      { id: EXISTING_ROW.id, updatedAt: PERSISTED_UPDATED_AT },
    ])
  })

  it('does not probe when the patch touches no unique column', async () => {
    await updateRow(
      {
        secretProvenance: undefined,
        capabilityGovernedUserId: null,
        capabilityGovernedHoldsGrants: false,
        tableId: 'tbl-1',
        rowId: 'row-1',
        data: { age: 31 },
        workspaceId: 'ws-1',
      },
      TABLE,
      'req-1'
    )

    expect(checkUniqueConstraintsDb).not.toHaveBeenCalled()
  })

  it('probes against the merged row, so the excluded row is still the one being edited', async () => {
    await updateRow(
      {
        secretProvenance: undefined,
        capabilityGovernedUserId: null,
        capabilityGovernedHoldsGrants: false,
        tableId: 'tbl-1',
        rowId: 'row-1',
        data: { name: 'Grace' },
        workspaceId: 'ws-1',
      },
      TABLE,
      'req-1'
    )

    // The merged row is what gets probed, the excluded row is the one being
    // edited, and the schema is narrowed to the unique columns this patch
    // touched — the probe issues one query per column it is handed.
    expect(checkUniqueConstraintsDb).toHaveBeenCalledWith(
      'tbl-1',
      { name: 'Grace', age: 30 },
      { ...TABLE.schema, columns: [{ name: 'name', type: 'string', unique: true }] },
      'row-1',
      expect.anything()
    )
  })

  it('surfaces a duplicate on a column the patch does write', async () => {
    vi.mocked(getUniqueColumns).mockReturnValue([{ name: 'name', type: 'string', unique: true }])
    vi.mocked(checkUniqueConstraintsDb).mockResolvedValueOnce({
      valid: false,
      errors: ['Duplicate value for name'],
    })

    await expect(
      updateRow(
        {
          secretProvenance: undefined,
          capabilityGovernedUserId: null,
          capabilityGovernedHoldsGrants: false,
          tableId: 'tbl-1',
          rowId: 'row-1',
          data: { name: 'Grace' },
          workspaceId: 'ws-1',
        },
        TABLE,
        'req-1'
      )
    ).rejects.toThrow(/Duplicate value for name/)
  })
})
