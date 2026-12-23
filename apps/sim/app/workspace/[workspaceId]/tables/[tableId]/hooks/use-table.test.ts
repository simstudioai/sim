import { reactQueryMock, reactQueryMockFns } from '@sim/testing/mocks/react-query.mock'
import { tableConstantsMock } from '@sim/testing/mocks/table-constants.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Capture useEffect calls so tests can trigger them manually.
const capturedEffects: Array<() => undefined | (() => void)> = []

// Mock React hooks to be passthrough so useTable() can be called without a
// React root. useCallback returns its function arg; useMemo executes
// immediately; useEffect is captured for manual triggering.
vi.mock('react', () => ({
  useCallback: (fn: unknown) => fn,
  useMemo: (fn: () => unknown) => fn(),
  useEffect: (fn: () => undefined | (() => void)) => {
    capturedEffects.push(fn)
  },
  useRef: (init: unknown) => ({ current: init }),
}))

const mockGetQueryData = reactQueryMockFns.mockQueryClient.getQueryData
const mockFetchNextPage = vi.fn()

vi.mock('@tanstack/react-query', () => reactQueryMock)

vi.mock('@/hooks/queries/tables', () => ({
  tableRowsInfiniteOptions: vi.fn(({ tableId, pageSize, filter, sort }) => ({
    queryKey: [
      'tables',
      'detail',
      tableId,
      'rows',
      'infinite',
      JSON.stringify({ pageSize, filter, sort }),
    ],
    queryFn: vi.fn(),
    initialPageParam: 0,
    staleTime: 30000,
  })),
  useInfiniteTableRows: vi.fn(() => ({
    data: { pages: [] },
    isLoading: false,
    refetch: vi.fn().mockResolvedValue(undefined),
    fetchNextPage: mockFetchNextPage,
    hasNextPage: false,
    isFetchingNextPage: false,
  })),
  useTable: vi.fn(() => ({
    data: undefined,
    isLoading: false,
  })),
}))

vi.mock('@/hooks/queries/workflows', () => ({
  useWorkflows: vi.fn(() => ({ data: undefined })),
  useWorkflowStates: vi.fn(() => new Map()),
}))

vi.mock('@/blocks', () => ({
  getBlock: vi.fn(() => undefined),
}))

vi.mock('@/lib/table/constants', () => tableConstantsMock)

import { ApiClientError } from '@/lib/api/client/errors'
import { useTable } from '@/app/workspace/[workspaceId]/tables/[tableId]/hooks/use-table'
import { useInfiniteTableRows, useTable as useTableQuery } from '@/hooks/queries/tables'

const WORKSPACE_ID = 'ws-1'
const TABLE_ID = 'tbl-1'
const QUERY_OPTIONS = { filter: null, sort: null }

function makeRow(id: string, position: number) {
  return { id, data: { name: `Row ${id}` }, position, executions: {} }
}

function makePages(rowsPerPage: number[], totalCount: number | null) {
  return rowsPerPage.map((count, pageIdx) => ({
    rows: Array.from({ length: count }, (_, i) =>
      makeRow(`r${pageIdx * 1000 + i}`, pageIdx * 1000 + i)
    ),
    totalCount,
  }))
}

const OK = { status: 'success', hasNextPage: false } as const

function makeHook(queryOptions = QUERY_OPTIONS) {
  return useTable({ workspaceId: WORKSPACE_ID, tableId: TABLE_ID, queryOptions })
}

beforeEach(() => {
  capturedEffects.length = 0
  mockGetQueryData.mockReturnValue(undefined)
  mockFetchNextPage.mockResolvedValue(OK)
})

describe('useTable – ensureAllRowsLoaded', () => {
  it('keeps paging past a short page when the count says more rows exist', async () => {
    // The regression this termination rule exists for: a page shorter than the
    // requested size must not be read as end-of-table.
    const [shortPage] = makePages([36], 100)
    const rest = {
      rows: Array.from({ length: 64 }, (_, i) => makeRow(`r${1000 + i}`, 1000 + i)),
      totalCount: null,
    }
    mockGetQueryData
      .mockReturnValueOnce({ pages: [shortPage] }) // iter 1 check: 36 < 100 → fetch
      .mockReturnValueOnce({ pages: [shortPage, rest] }) // iter 1 progress: 2 > 1
      .mockReturnValue({ pages: [shortPage, rest] }) // iter 2 check: covered → break; final read
    const { ensureAllRowsLoaded } = makeHook()
    const rows = await ensureAllRowsLoaded()
    expect(rows).toHaveLength(100)
    expect(mockFetchNextPage).toHaveBeenCalledTimes(1)
  })

  it('drains until an empty page when the count is unknown', async () => {
    const [page0] = makePages([1000], null)
    const emptyPage = { rows: [], totalCount: null }
    mockGetQueryData
      .mockReturnValueOnce({ pages: [page0] }) // iter 1 check: unknown count → fetch
      .mockReturnValueOnce({ pages: [page0, emptyPage] }) // iter 1 progress: 2 > 1
      .mockReturnValue({ pages: [page0, emptyPage] }) // iter 2 check: empty page → break; final read
    const { ensureAllRowsLoaded } = makeHook()
    const rows = await ensureAllRowsLoaded()
    expect(rows).toHaveLength(1000)
    expect(mockFetchNextPage).toHaveBeenCalledTimes(1)
  })

  it('throws when a fetch makes no progress instead of spinning', async () => {
    // A cancelQueries race can resolve fetchNextPage without appending a page.
    mockGetQueryData.mockReturnValue({ pages: makePages([1000], 2000) })
    const { ensureAllRowsLoaded } = makeHook()
    await expect(ensureAllRowsLoaded()).rejects.toThrow('no progress')
    expect(mockFetchNextPage).toHaveBeenCalledTimes(1)
  })
})

describe('useTable – ensureRowsLoadedUpTo', () => {
  it('loads one row past the cap to make hasMore exact at the boundary', async () => {
    const [page0, page1] = makePages([1000, 1000], 2000)
    mockGetQueryData
      .mockReturnValueOnce({ pages: [page0] }) // check: at cap but more exist → fetch
      .mockReturnValueOnce({ pages: [page0, page1] }) // progress: 2 > 1
      .mockReturnValue({ pages: [page0, page1] }) // check: past cap → break; final read
    const { ensureRowsLoadedUpTo } = makeHook()
    const result = await ensureRowsLoadedUpTo(1000)
    expect(result.rows).toHaveLength(1000)
    expect(result.hasMore).toBe(true)
    expect(mockFetchNextPage).toHaveBeenCalledTimes(1)
  })
})

const TABLE = { id: TABLE_ID, name: 'Accounts', schema: { columns: [] } }

/** A read that loaded once, then failed with `status` on a background refetch. */
function failedAfterLoad<T>(data: T, status: number) {
  return {
    data,
    error: new ApiClientError({ status, message: 'Request failed', body: null }),
    isError: true,
    isSuccess: false,
    isLoading: false,
    isFetching: false,
    refetch: vi.fn(),
  }
}

describe('useTable – a failed read', () => {
  it('clears the table when the server refuses a refetch, without calling it missing', () => {
    vi.mocked(useTableQuery).mockReturnValueOnce(failedAfterLoad(TABLE, 403) as never)
    const { tableData, isTableNotFound, tableError } = makeHook()
    expect({ tableData, isTableNotFound, failed: tableError !== null }).toEqual({
      tableData: undefined,
      isTableNotFound: false,
      failed: true,
    })
  })

  it('calls the table missing only on a 404', () => {
    vi.mocked(useTableQuery).mockReturnValueOnce(failedAfterLoad(TABLE, 404) as never)
    expect(makeHook().isTableNotFound).toBe(true)
  })

  it('keeps the table on screen through a refetch that fails for another reason', () => {
    vi.mocked(useTableQuery).mockReturnValueOnce(failedAfterLoad(TABLE, 500) as never)
    const { tableData, isTableNotFound } = makeHook()
    expect(tableData).toBe(TABLE)
    expect(isTableNotFound).toBe(false)
  })

  it('clears the rows when the server refuses a refetch, and keeps them through any other failure', () => {
    const pages = { pages: makePages([3], 3) }
    vi.mocked(useInfiniteTableRows).mockReturnValueOnce({
      ...failedAfterLoad(pages, 403),
      isFetchNextPageError: false,
    } as never)
    const refused = makeHook()
    vi.mocked(useInfiniteTableRows).mockReturnValueOnce({
      ...failedAfterLoad(pages, 500),
      isFetchNextPageError: false,
    } as never)
    const failed = makeHook()
    expect([refused.rows.length, failed.rows.length, failed.rowsError !== null]).toEqual([
      0,
      3,
      true,
    ])
  })
})
