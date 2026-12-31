/**
 * CSV import orchestration — the logic both the first-party and public import
 * routes delegate to, so neither can drift on what an import actually does.
 */
import { Readable } from 'node:stream'
import { tableBillingMock, tableBillingMockFns } from '@sim/testing/mocks/table-billing.mock'
import { tableEventsMock } from '@sim/testing/mocks/table-events.mock'
import {
  tableJobsServiceMock,
  tableJobsServiceMockFns,
} from '@sim/testing/mocks/table-jobs-service.mock'
import {
  tableRowsServiceMock,
  tableRowsServiceMockFns,
} from '@sim/testing/mocks/table-rows-service.mock'
import { tableServiceMock, tableServiceMockFns } from '@sim/testing/mocks/table-service.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockImportAppendRows, mockImportReplaceRows } = vi.hoisted(() => ({
  mockImportAppendRows: vi.fn(),
  mockImportReplaceRows: vi.fn(),
}))

vi.mock('@/lib/table/jobs/service', () => tableJobsServiceMock)
vi.mock('@/lib/table/import-data', () => ({
  importAppendRows: mockImportAppendRows,
  importReplaceRows: mockImportReplaceRows,
}))
vi.mock('@/lib/table/billing', () => tableBillingMock)
vi.mock('@/lib/table/rows/service', () => tableRowsServiceMock)
vi.mock('@/lib/table/service', () => tableServiceMock)
vi.mock('@/lib/table/events', () => tableEventsMock)

import { performCreateTableFromCsv, performTableCsvImport } from '@/lib/table/orchestration/import'

const mockMarkTableJobRunning = tableJobsServiceMockFns.mockMarkTableJobRunning
const mockReleaseJobClaim = tableJobsServiceMockFns.mockReleaseJobClaim
const mockGetMaxRowsPerTable = tableBillingMockFns.mockGetMaxRowsPerTable
const mockGetWorkspaceTableLimits = tableBillingMockFns.mockGetWorkspaceTableLimits
const mockBatchInsertRows = tableRowsServiceMockFns.mockBatchInsertRows
const mockDispatchAfterBatchInsert = tableRowsServiceMockFns.mockDispatchAfterBatchInsert
const mockCreateTable = tableServiceMockFns.mockCreateTable
const mockDeleteTable = tableServiceMockFns.mockDeleteTable

const TABLE = {
  id: 'table-1',
  name: 'contacts',
  workspaceId: 'ws-1',
  rowCount: 10,
  archivedAt: null,
  jobStatus: null,
  schema: {
    columns: [
      { id: 'col_email', name: 'email', type: 'string', required: false, unique: false },
      { id: 'col_name', name: 'name', type: 'string', required: false, unique: false },
    ],
  },
} as never

const CSV = 'email,name\na@b.c,Ann\nd@e.f,Dan\n'

function csvStream(text = CSV) {
  return Readable.from([Buffer.from(text)])
}

function importParams(overrides: Record<string, unknown> = {}) {
  return {
    table: TABLE,
    workspaceId: 'ws-1',
    userId: 'user-1',
    fileStream: csvStream(),
    fileName: 'contacts.csv',
    fallbackDelimiter: ',' as const,
    mode: 'append' as const,
    timezone: 'UTC',
    requestId: 'req-1',
    capabilityGovernedUserId: 'user-1' as string | null,
    capabilityGovernedHoldsGrants: true,
    ...overrides,
  }
}

beforeEach(() => {
  mockMarkTableJobRunning.mockResolvedValue(true)
  mockReleaseJobClaim.mockResolvedValue(undefined)
  mockGetMaxRowsPerTable.mockResolvedValue(1000)
  mockImportAppendRows.mockResolvedValue({
    inserted: [{ id: 'row-1' }, { id: 'row-2' }],
    table: TABLE,
  })
  mockImportReplaceRows.mockResolvedValue({ insertedCount: 2, deletedCount: 10 })
  mockGetWorkspaceTableLimits.mockResolvedValue({ maxTables: 10, maxRowsPerTable: 1000 })
  mockCreateTable.mockResolvedValue(TABLE)
  mockDeleteTable.mockResolvedValue(undefined)
  mockBatchInsertRows.mockImplementation(async ({ rows }: { rows: unknown[] }) =>
    rows.map((_, index) => ({ id: `row-${index}` }))
  )
})

describe('performTableCsvImport', () => {
  /**
   * The rows an import lands start the table's workflow columns, and those
   * cells gate their tools on the governed subject. Dropping it here would run
   * the importing member's cells with no per-tool gate at all — the one thing
   * `null` means on this field.
   */
  it('dispatches the auto-fired cells under the importing person', async () => {
    await performTableCsvImport(
      importParams({ capabilityGovernedUserId: 'user-9', capabilityGovernedHoldsGrants: true })
    )

    expect(mockDispatchAfterBatchInsert).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'req-1',
      'user-1',
      'user-9',
      true
    )
    expect(mockImportAppendRows).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ capabilityGovernedUserId: 'user-9' })
    )
  })

  it('holds the table job slot for the write and releases it before returning', async () => {
    await performTableCsvImport(importParams())

    expect(mockMarkTableJobRunning).toHaveBeenCalledWith('table-1', expect.any(String), 'import')
    // Released before the response, so a client refetch never observes the claim.
    expect(mockReleaseJobClaim).toHaveBeenCalledWith('table-1', expect.any(String))
  })

  it('releases the claim even when the write throws', async () => {
    mockImportAppendRows.mockRejectedValue(new Error('boom'))

    const result = await performTableCsvImport(importParams())

    expect(result.success).toBe(false)
    expect(result.errorCode).toBe('internal')
    expect(mockReleaseJobClaim).toHaveBeenCalled()
  })

  it('refuses when another job already holds the slot', async () => {
    mockMarkTableJobRunning.mockResolvedValue(false)

    const result = await performTableCsvImport(importParams())

    expect(result).toMatchObject({ success: false, errorCode: 'conflict' })
    expect(mockImportAppendRows).not.toHaveBeenCalled()
    // Nothing was claimed, so nothing may be released — releasing here would
    // free the *other* job's slot.
    expect(mockReleaseJobClaim).not.toHaveBeenCalled()
  })

  it('refuses an import that would exceed the plan row limit, before writing', async () => {
    mockGetMaxRowsPerTable.mockResolvedValue(11)

    const result = await performTableCsvImport(importParams())

    expect(result).toMatchObject({ success: false, errorCode: 'validation' })
    expect(result.error).toContain('exceed table row limit')
    expect(mockImportAppendRows).not.toHaveBeenCalled()
  })

  it('reports the row limit for an over-limit file before contending for the job slot', async () => {
    mockMarkTableJobRunning.mockResolvedValue(false)
    mockGetMaxRowsPerTable.mockResolvedValue(11)
    const threeRows = `${CSV}g@h.i,Gus\n`

    const append = await performTableCsvImport(importParams())
    const replaceWithinLimit = await performTableCsvImport(
      importParams({ mode: 'replace', fileStream: csvStream(threeRows) })
    )
    mockGetMaxRowsPerTable.mockResolvedValue(2)
    const replaceOverLimit = await performTableCsvImport(
      importParams({ mode: 'replace', fileStream: csvStream(threeRows) })
    )

    expect(append).toMatchObject({ success: false, errorCode: 'validation' })
    expect(append.error).toContain('Append would exceed table row limit')
    expect(replaceWithinLimit).toMatchObject({ success: false, errorCode: 'conflict' })
    expect(replaceOverLimit).toMatchObject({ success: false, errorCode: 'validation' })
    expect(replaceOverLimit.error).toContain('Replace would exceed table row limit (2)')
  })

  it('lets timers run while coercing a large file instead of holding the event loop', async () => {
    const rowCount = 50_000
    const lines = ['email,name']
    for (let i = 0; i < rowCount; i++) lines.push(`user${i}@example.com,Name ${i}`)
    let timerFired = false
    let timerFiredBeforeWrite = false
    mockGetMaxRowsPerTable.mockResolvedValue(-1)
    mockImportAppendRows.mockImplementation(async () => {
      timerFiredBeforeWrite = timerFired
      return { inserted: [], table: TABLE }
    })

    setTimeout(() => {
      timerFired = true
    }, 0)
    const result = await performTableCsvImport(
      importParams({ fileStream: csvStream(`${lines.join('\n')}\n`) })
    )

    expect(result.success).toBe(true)
    expect(timerFiredBeforeWrite).toBe(true)
  })

  it('rejects an archived table and a table with a job already running', async () => {
    const archived = await performTableCsvImport(
      importParams({ table: { ...TABLE, archivedAt: new Date() } })
    )
    expect(archived).toMatchObject({ success: false, errorCode: 'validation' })

    const busy = await performTableCsvImport(
      importParams({ table: { ...TABLE, jobStatus: 'running' } })
    )
    expect(busy).toMatchObject({ success: false, errorCode: 'conflict' })

    expect(mockMarkTableJobRunning).not.toHaveBeenCalled()
  })

  it('rejects a file whose headers map to nothing on the table', async () => {
    const result = await performTableCsvImport(
      importParams({ fileStream: csvStream('alpha,beta\n1,2\n') })
    )

    expect(result).toMatchObject({ success: false, errorCode: 'validation' })
    expect(result.error).toContain('No CSV headers map to columns')
    expect(mockMarkTableJobRunning).not.toHaveBeenCalled()
  })

  /**
   * The parser drops malformed records silently, so a buffered import used to
   * finish with a smaller table and nothing distinguishing it from a clean one.
   */
  describe('rejection accounting', () => {
    it('reports the records a malformed CSV silently dropped', async () => {
      const result = await performTableCsvImport(
        importParams({
          fileStream: csvStream('email,name\na@b.c,Ann\nd@e.f,"unterminated\ng@h.i,Gil\n'),
        })
      )

      expect(result.success).toBe(true)
      expect(result.data?.rejections?.rowsRejected).toBeGreaterThan(0)
      expect(result.data?.rejections?.rejectedSamples[0]).toMatchObject({
        code: 'CSV_QUOTE_NOT_CLOSED',
      })
    })

    it('counts cells the target column type could not represent', async () => {
      const result = await performTableCsvImport(
        importParams({
          table: {
            ...TABLE,
            schema: {
              columns: [
                { id: 'col_age', name: 'age', type: 'number', required: false, unique: false },
              ],
            },
          },
          fileStream: csvStream('age\n42\nnot-a-number\n'),
        })
      )

      expect(result.success).toBe(true)
      expect(result.data?.rejections).toEqual({
        rowsRejected: 0,
        cellsRejected: 1,
        rejectedSamples: [],
      })
    })

    it('counts invalid TTL cells that the import blanks', async () => {
      const result = await performTableCsvImport(
        importParams({
          table: {
            ...TABLE,
            schema: {
              columns: [
                {
                  id: 'col_expires_at',
                  name: 'expires_at',
                  type: 'ttl',
                  required: false,
                  unique: false,
                },
              ],
            },
          },
          fileStream: csvStream('expires_at\n2023-11-14T22:13:20Z\nnot-a-date\n'),
        })
      )

      expect(result.success).toBe(true)
      expect(result.data?.rejections).toEqual({
        rowsRejected: 0,
        cellsRejected: 1,
        rejectedSamples: [],
      })
      expect(mockImportAppendRows.mock.calls[0][2]).toEqual([
        { col_expires_at: '2023-11-14T22:13:20-00:00' },
        { col_expires_at: null },
      ])
    })
  })

  it('rejects createColumns naming a header the file does not have', async () => {
    const result = await performTableCsvImport(importParams({ createColumns: ['phone'] }))

    expect(result).toMatchObject({ success: false, errorCode: 'validation' })
    expect(result.error).toContain('unknown CSV headers')
  })

  it('creates the requested columns with ids the coerced rows already key by', async () => {
    const result = await performTableCsvImport(
      importParams({ fileStream: csvStream('email,phone\na@b.c,555\n'), createColumns: ['phone'] })
    )

    expect(result.success).toBe(true)
    const [, additions, rows] = mockImportAppendRows.mock.calls[0]
    expect(additions).toEqual([{ id: expect.any(String), name: 'phone', type: expect.any(String) }])
    // The id is pre-assigned so the prospective schema used to coerce and the
    // column the write creates share one key — otherwise the values land under
    // a key nothing reads.
    expect(Object.keys(rows[0])).toContain(additions[0].id)
  })
})

describe('performCreateTableFromCsv', () => {
  function createParams(text: string) {
    return {
      workspaceId: 'ws-1',
      userId: 'user-1',
      fileStream: csvStream(text),
      fileName: 'contacts.csv',
      fallbackDelimiter: ',' as const,
      folderId: null,
      timezone: 'UTC',
      requestId: 'req-1',
      capabilityGovernedUserId: 'user-1',
      capabilityGovernedHoldsGrants: true,
    }
  }

  it('reports the records a malformed CSV silently dropped', async () => {
    const result = await performCreateTableFromCsv(
      createParams('email,name\na@b.c,Ann\nd@e.f,"unterminated\ng@h.i,Gil\n')
    )

    expect(result.success).toBe(true)
    expect(result.data?.rejections?.rowsRejected).toBeGreaterThan(0)
    expect(result.data?.rejections?.rejectedSamples[0]).toMatchObject({
      code: 'CSV_QUOTE_NOT_CLOSED',
    })
  })
})
