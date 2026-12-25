'use client'

import { useCallback, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { isApiClientError, isBlockingQueryError } from '@/lib/api/client/errors'
import type {
  ColumnDefinition,
  TableDefinition,
  TablePredicate,
  TableRow,
  WorkflowGroup,
} from '@/lib/table'
import { TABLE_LIMITS } from '@/lib/table/constants'
import { prunePredicateForColumns } from '@/lib/table/query-builder/converters'
import { resolveWorkflowGroupDeploymentMode } from '@/lib/table/workflow-groups/deployment-mode'
import type { FlattenOutputsBlockInput } from '@/lib/workflows/blocks/flatten-outputs'
import { getBlockDisplay } from '@/blocks/display'
import {
  tableRowsInfiniteOptions,
  useInfiniteTableRows,
  useTable as useTableQuery,
} from '@/hooks/queries/tables'
import { countLoadedTableRows, hasMoreTableRows } from '@/hooks/queries/utils/table-rows-pagination'
import { useWorkflows, useWorkflowStates } from '@/hooks/queries/workflows'
import type { WorkflowMetadata } from '@/stores/workflows/registry/types'
import type { WorkflowState } from '@/stores/workflows/workflow/types'
import type { BlockIconInfo, ColumnSourceInfo } from '../components/table-grid/types'
import type { QueryOptions } from '../types'

const EMPTY_COLUMNS: ColumnDefinition[] = []
const EMPTY_GROUPS: WorkflowGroup[] = []

interface UseTableParams {
  workspaceId: string
  tableId: string
  queryOptions: QueryOptions
}

interface FetchNextPageResult {
  hasNextPage: boolean
}

export interface UseTableReturn {
  tableData: TableDefinition | undefined
  isLoadingTable: boolean
  /** The table read failed, or null. Set on a failed background refetch too, while `tableData` stays. */
  tableError: Error | null
  /** The server answered 404, or the read succeeded with no table. */
  isTableNotFound: boolean
  isFetchingTable: boolean
  refetchTable: () => void
  /** Flattened across every fetched infinite-query page. */
  rows: TableRow[]
  /** Filter-scoped total row count (server COUNT(*) for the active filter); null until loaded. */
  rowTotal: number | null
  /**
   * The filter actually sent to the server: `queryOptions.filter` minus any
   * condition the current schema makes invalid. Anything server-bound —
   * select-all run/stop/delete — must scope with THIS, not the raw filter, or
   * the action targets a predicate the grid isn't displaying.
   */
  filter: TablePredicate | null
  isLoadingRows: boolean
  /**
   * Why the rows read failed (e.g. a filter the server rejects), or null. A
   * failed next page is not reported here: the caller of `fetchNextPage` gets it.
   */
  rowsError: Error | null
  /** The rows read failed with nothing usable to show, so `rows` is empty. */
  rowsBlocked: boolean
  /** A retry of the failed read is in flight. */
  isFetchingRows: boolean
  refetchRows: () => void
  /**
   * The resolved value's `hasNextPage` reflects the post-fetch cache state —
   * read from this rather than the hook's `hasNextPage`, which only updates on
   * the next React render.
   */
  fetchNextPage: () => Promise<FetchNextPageResult>
  hasNextPage: boolean
  isFetchingNextPage: boolean
  workflows: WorkflowMetadata[] | undefined
  columns: ColumnDefinition[]
  tableWorkflowGroups: WorkflowGroup[]
  workflowStates: Map<string, WorkflowState | null>
  /** Headers read from this map instead of each subscribing to its own workflow-state query. */
  columnSourceInfo: Map<string, ColumnSourceInfo>
  /**
   * Fetches any missing pages then returns the full flat row list from cache.
   * Safe to read immediately — no React re-render required. Gate bulk ops that
   * need the complete row set behind this.
   */
  ensureAllRowsLoaded: () => Promise<TableRow[]>
  /**
   * Pages until the cache holds at least `maxRows` rows (or no more pages
   * exist), then returns the first `maxRows` from cache plus whether more
   * remain. Unlike {@link ensureAllRowsLoaded} it stops early, so size-bound
   * ops (clipboard copy) don't drain an entire large table. Filter/sort-aware.
   */
  ensureRowsLoadedUpTo: (maxRows: number) => Promise<{ rows: TableRow[]; hasMore: boolean }>
}

/**
 * Local interaction state (drag, resize, selection, editing) intentionally
 * stays in the `Table` component — moving it here would push every keystroke
 * through this hook's return value and re-render everything.
 */
export function useTable({ workspaceId, tableId, queryOptions }: UseTableParams): UseTableReturn {
  const queryClient = useQueryClient()
  const tableQuery = useTableQuery(workspaceId, tableId)
  const tableBlocked = isBlockingQueryError(tableQuery)
  const tableData = tableBlocked ? undefined : tableQuery.data
  const isLoadingTable = tableQuery.isLoading
  const tableError = tableQuery.error
  const isTableNotFound =
    (tableBlocked && isApiClientError(tableError) && tableError.status === 404) ||
    (tableQuery.isSuccess && !tableQuery.data)
  const { refetch: refetchTableQuery } = tableQuery
  const refetchTable = useCallback(() => {
    void refetchTableQuery()
  }, [refetchTableQuery])

  // Applied filters outlive the schema they were built against: converting a
  // column to `select`, or toggling its `multiple`, can strand an operator the
  // server rejects outright, which would fail every subsequent rows query. Prune
  // here, above every consumer of the rows query key, so the paged helpers below
  // can't rebuild the key from the unpruned filter and drift.
  const filter = useMemo(
    () => prunePredicateForColumns(queryOptions.filter ?? null, tableData?.schema?.columns ?? []),
    [queryOptions.filter, tableData?.schema?.columns]
  )

  const rowsQuery = useInfiniteTableRows({
    workspaceId,
    tableId,
    pageSize: TABLE_LIMITS.MAX_QUERY_LIMIT,
    filter,
    sort: queryOptions.sort,
    enabled: Boolean(workspaceId && tableId),
  })
  const {
    isLoading: isLoadingRows,
    error: rowsQueryError,
    isFetching: isFetchingRows,
    isFetchNextPageError,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = rowsQuery
  const rowsBlocked = isBlockingQueryError(rowsQuery)
  const rowsData = rowsBlocked ? undefined : rowsQuery.data

  const rows = useMemo<TableRow[]>(
    () => rowsData?.pages.flatMap((p) => p.rows) ?? [],
    [rowsData?.pages]
  )

  const rowsError = rowsBlocked || !isFetchNextPageError ? rowsQueryError : null

  // Server-side COUNT(*) for the active filter (page 0 only). Null until the first page lands;
  // callers fall back to the table's unfiltered `rowCount`. This is the true "select all" total —
  // it reflects the filter, unlike `tableData.rowCount`.
  const rowTotal = useMemo<number | null>(
    () => rowsData?.pages[0]?.totalCount ?? null,
    [rowsData?.pages]
  )

  const refetchRows = useCallback(() => {
    void refetch()
  }, [refetch])

  const ensureAllRowsLoaded = useCallback(async (): Promise<TableRow[]> => {
    if (!workspaceId || !tableId) return []

    const opts = tableRowsInfiniteOptions({
      workspaceId,
      tableId,
      pageSize: TABLE_LIMITS.MAX_QUERY_LIMIT,
      filter,
      sort: queryOptions.sort,
    })

    // getQueryData bypasses React's render cycle — pages added by fetchNextPage
    // are visible synchronously after each await without waiting for a re-render.
    while (true) {
      const pages = queryClient.getQueryData(opts.queryKey)?.pages ?? []
      if (!hasMoreTableRows(pages)) break
      const result = await fetchNextPage()
      if (result.status === 'error') {
        throw result.error ?? new Error("Couldn't load rows")
      }
      const after = queryClient.getQueryData(opts.queryKey)?.pages.length ?? 0
      if (after <= pages.length) {
        // A cancelQueries race (optimistic mutation) can resolve the fetch without
        // appending a page; retrying would spin forever on the same state.
        throw new Error('Table rows pagination made no progress')
      }
    }

    return queryClient.getQueryData(opts.queryKey)?.pages.flatMap((p) => p.rows) ?? []
  }, [workspaceId, tableId, filter, queryOptions.sort, queryClient, fetchNextPage])

  const ensureRowsLoadedUpTo = useCallback(
    async (maxRows: number): Promise<{ rows: TableRow[]; hasMore: boolean }> => {
      if (!workspaceId || !tableId) return { rows: [], hasMore: false }

      const opts = tableRowsInfiniteOptions({
        workspaceId,
        tableId,
        pageSize: TABLE_LIMITS.MAX_QUERY_LIMIT,
        filter,
        sort: queryOptions.sort,
      })

      // Load one past the cap when needed so `hasMore` is exact: with the cap
      // covered but hasMoreTableRows still true, row `maxRows + 1` confirms it.
      while (true) {
        const pages = queryClient.getQueryData(opts.queryKey)?.pages ?? []
        if (countLoadedTableRows(pages) > maxRows || !hasMoreTableRows(pages)) break
        const result = await fetchNextPage()
        if (result.status === 'error') {
          throw result.error ?? new Error("Couldn't load rows")
        }
        const after = queryClient.getQueryData(opts.queryKey)?.pages.length ?? 0
        if (after <= pages.length) {
          throw new Error('Table rows pagination made no progress')
        }
      }

      const pages = queryClient.getQueryData(opts.queryKey)?.pages ?? []
      const all = pages.flatMap((p) => p.rows)
      return {
        rows: all.length > maxRows ? all.slice(0, maxRows) : all,
        hasMore: all.length > maxRows || hasMoreTableRows(pages),
      }
    },
    [workspaceId, tableId, filter, queryOptions.sort, queryClient, fetchNextPage]
  )

  const fetchNextPageWrapped = useCallback(async () => {
    const result = await fetchNextPage()
    if (result.status === 'error') {
      throw result.error ?? new Error("Couldn't load more rows")
    }
    return { hasNextPage: Boolean(result.hasNextPage) }
  }, [fetchNextPage])

  const { data: workflows } = useWorkflows(workspaceId)

  const columns = useMemo(
    () => tableData?.schema?.columns || EMPTY_COLUMNS,
    [tableData?.schema?.columns]
  )

  const tableWorkflowGroups = useMemo<WorkflowGroup[]>(
    () => tableData?.schema?.workflowGroups ?? EMPTY_GROUPS,
    [tableData?.schema?.workflowGroups]
  )

  const workflowStates = useWorkflowStates(
    useMemo(() => tableWorkflowGroups.map((g) => g.workflowId), [tableWorkflowGroups])
  )

  const columnSourceInfo = useMemo<Map<string, ColumnSourceInfo>>(() => {
    const map = new Map<string, ColumnSourceInfo>()
    for (const group of tableWorkflowGroups) {
      // Enrichment groups have no workflow blocks; their output columns render
      // with the standard column-type icon (the meta-header already carries the
      // enrichment's icon), so we skip building source info for them.
      if (group.type === 'enrichment') continue
      const state = workflowStates.get(group.workflowId)
      const blocks = (state as { blocks?: Record<string, FlattenOutputsBlockInput> } | null)?.blocks
      // `useWorkflowStates` only fetches the live draft, so we can only judge
      // "block missing" for live-mode groups. A deployed-mode group runs a
      // different graph we don't load client-side — don't risk a false badge.
      const isLiveMode = resolveWorkflowGroupDeploymentMode(group) === 'live'
      for (const out of group.outputs) {
        const block = blocks?.[out.blockId]
        const blockConfig = block?.type ? getBlockDisplay(block.type) : undefined
        const blockIconInfo: BlockIconInfo | undefined = blockConfig?.icon
          ? { icon: blockConfig.icon, color: blockConfig.bgColor || '#2F55FF' }
          : undefined
        const blockName = block?.name?.trim() || undefined
        // Flag a missing source block only once the workflow state has loaded
        // (truthy `blocks`), so a still-loading workflow never flashes the badge.
        const blockMissing = Boolean(isLiveMode && blocks && out.blockId && !block)
        map.set(out.columnName, { blockIconInfo, blockName, blockMissing })
      }
    }
    return map
  }, [tableWorkflowGroups, workflowStates])

  return {
    tableData,
    isLoadingTable,
    tableError,
    isTableNotFound,
    isFetchingTable: tableQuery.isFetching,
    refetchTable,
    rows,
    rowTotal,
    filter,
    isLoadingRows,
    rowsError,
    rowsBlocked,
    isFetchingRows,
    refetchRows,
    fetchNextPage: fetchNextPageWrapped,
    hasNextPage: Boolean(hasNextPage),
    isFetchingNextPage,
    workflows,
    columns,
    tableWorkflowGroups,
    workflowStates,
    columnSourceInfo,
    ensureAllRowsLoaded,
    ensureRowsLoadedUpTo,
  }
}
