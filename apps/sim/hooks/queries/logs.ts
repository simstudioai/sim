import { useEffect } from 'react'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { chunkArray, sleep } from '@sim/utils/helpers'
import {
  type InfiniteData,
  keepPreviousData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  type DashboardStatsResponse,
  type ExecutionSnapshotData,
  getDashboardStatsContract,
  getExecutionSnapshotContract,
  getLogByExecutionIdContract,
  getLogDetailContract,
  listLogsContract,
  type ListLogsQuery,
  PURGE_LOGS_MAX_RUNS,
  type PurgedRun,
  purgeLogsContract,
  type WorkflowLogDetail,
  type WorkflowLogRow,
  type WorkflowLogSummary,
  type WorkflowStats,
} from '@/lib/api/contracts/logs'
import { cancelWorkflowExecutionContract } from '@/lib/api/contracts/workflows'
import { getEndDateFromTimeRange, getStartDateFromTimeRange } from '@/lib/logs/filters'
import { parseQuery, queryToApiParams } from '@/lib/logs/query-parser'
import { isLiveWorkflowExecutionStatus } from '@/lib/logs/types'
import { prefetchQueryOnIntent } from '@/hooks/queries/utils/prefetch-query-on-intent'
import type { TimeRange } from '@/stores/logs/filters/types'

export type { DashboardStatsResponse, WorkflowStats }

export type LogSortBy = 'date' | 'duration' | 'cost' | 'status'
type LogSortOrder = 'asc' | 'desc'

const LOG_LIST_STALE_TIME = 30 * 1000
const LOG_SNAPSHOT_STALE_TIME = 'static' as const
export const NEW_LOG_COUNT_STALE_TIME = 10 * 1000
const LOG_SNAPSHOT_UPDATES_STALE_TIME = 60 * 1000
const LOG_DETAIL_STALE_TIME = 30 * 1000
const LOG_BY_EXECUTION_STALE_TIME = 30 * 1000
const LOG_DASHBOARD_STATS_STALE_TIME = 30 * 1000
const EXECUTION_SNAPSHOT_STALE_TIME = 5 * 60 * 1000
const CANCELLATION_POLL_INTERVAL_MS = 750
const CANCELLATION_POLL_ATTEMPTS = 20

export const logKeys = {
  all: ['logs'] as const,
  lists: () => [...logKeys.all, 'list'] as const,
  list: (workspaceId: string | undefined, filters: LogFilters) =>
    [...logKeys.lists(), workspaceId ?? '', filters] as const,
  snapshot: (workspaceId: string | undefined, filters: LogFilters) =>
    [...logKeys.list(workspaceId, filters), 'snapshot'] as const,
  newCounts: () => [...logKeys.all, 'newCount'] as const,
  newCount: (workspaceId: string | undefined, filters: LogFilters, snapshotAt?: string) =>
    [...logKeys.newCounts(), workspaceId ?? '', filters, snapshotAt ?? ''] as const,
  updates: () => [...logKeys.all, 'updates'] as const,
  update: (workspaceId: string | undefined, snapshot?: LogSnapshotPage) =>
    [
      ...logKeys.updates(),
      workspaceId ?? '',
      snapshot?.query,
      snapshot?.snapshotAt,
      snapshot?.revision,
    ] as const,
  details: () => [...logKeys.all, 'detail'] as const,
  detail: (workspaceId: string | undefined, logId: string | undefined) =>
    [...logKeys.details(), workspaceId ?? '', logId ?? ''] as const,
  /**
   * The detail with its trace span content, for the views that show it. Under the log's `detail`
   * key, so invalidating the detail invalidates it too.
   */
  fullDetail: (workspaceId: string | undefined, logId: string | undefined) =>
    [...logKeys.detail(workspaceId, logId), 'full'] as const,
  byExecutionAll: () => [...logKeys.all, 'byExecution'] as const,
  byExecution: (workspaceId: string | undefined, executionId: string | undefined) =>
    [...logKeys.byExecutionAll(), workspaceId ?? '', executionId ?? ''] as const,
  stats: () => [...logKeys.all, 'stats'] as const,
  stat: (workspaceId: string | undefined, filters: object) =>
    [...logKeys.stats(), workspaceId ?? '', filters] as const,
  executionSnapshots: () => [...logKeys.all, 'executionSnapshot'] as const,
  executionSnapshot: (executionId: string | undefined) =>
    [...logKeys.executionSnapshots(), executionId ?? ''] as const,
}

export interface LogFilters {
  timeRange: TimeRange
  startDate?: string
  endDate?: string
  level: string
  workflowIds: string[]
  folderIds: string[]
  triggers: string[]
  searchQuery: string
  limit: number
  sortBy: LogSortBy
  sortOrder: LogSortOrder
}

function applyFilterParams(
  params: URLSearchParams,
  filters: Omit<LogFilters, 'limit' | 'sortBy' | 'sortOrder'>
): void {
  if (filters.level !== 'all') {
    params.set('level', filters.level)
  }

  if (filters.triggers.length > 0) {
    params.set('triggers', filters.triggers.join(','))
  }

  if (filters.workflowIds.length > 0) {
    params.set('workflowIds', filters.workflowIds.join(','))
  }

  if (filters.folderIds.length > 0) {
    params.set('folderIds', filters.folderIds.join(','))
  }

  const startDate = getStartDateFromTimeRange(filters.timeRange, filters.startDate)
  if (startDate) {
    params.set('startDate', startDate.toISOString())
  }

  const endDate = getEndDateFromTimeRange(filters.timeRange, filters.endDate)
  if (endDate) {
    params.set('endDate', endDate.toISOString())
  }

  if (filters.searchQuery.trim()) {
    const parsedQuery = parseQuery(filters.searchQuery.trim())
    const searchParams = queryToApiParams(parsedQuery)

    for (const [key, value] of Object.entries(searchParams)) {
      params.set(key, value)
    }
  }
}

function buildListQuery(
  workspaceId: string,
  filters: LogFilters,
  cursor: string | null
): ListLogsQuery {
  const params = new URLSearchParams()
  applyFilterParams(params, filters)

  return {
    workspaceId,
    limit: filters.limit,
    sortBy: filters.sortBy,
    sortOrder: filters.sortOrder,
    ...(cursor ? { cursor } : {}),
    ...Object.fromEntries(params.entries()),
  }
}

interface LogsPage {
  logs: WorkflowLogSummary[]
  nextCursor: string | null
}

async function fetchLogsPage(
  workspaceId: string,
  filters: LogFilters,
  cursor: string | null,
  signal?: AbortSignal
): Promise<LogsPage> {
  const apiData = await requestJson(listLogsContract, {
    query: buildListQuery(workspaceId, filters, cursor),
    signal,
  })

  return {
    logs: apiData.data,
    nextCursor: apiData.nextCursor,
  }
}

/**
 * `outline` leaves trace span content out (`traceSpanContentOmitted`); {@link useLogTraceSpans}
 * reads it in full when a view shows it.
 */
async function fetchLogDetail(
  logId: string,
  workspaceId: string,
  signal?: AbortSignal,
  spans?: 'outline'
): Promise<WorkflowLogDetail> {
  const { data } = await requestJson(getLogDetailContract, {
    params: { id: logId },
    query: { workspaceId, spans },
    signal,
  })
  return data
}

interface UseLogsListOptions {
  enabled?: boolean
  refetchInterval?: number | false
}

export function useLogsList(
  workspaceId: string | undefined,
  filters: LogFilters,
  options?: UseLogsListOptions
) {
  return useInfiniteQuery({
    queryKey: logKeys.list(workspaceId, filters),
    queryFn: ({ pageParam, signal }) =>
      fetchLogsPage(workspaceId as string, filters, pageParam, signal),
    enabled: Boolean(workspaceId) && (options?.enabled ?? true),
    refetchInterval: options?.refetchInterval ?? false,
    staleTime: LOG_LIST_STALE_TIME,
    placeholderData: keepPreviousData,
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  })
}

interface LogSnapshotCursor {
  cursor: string
  snapshotAt?: string
  revision?: string
  query: ListLogsQuery
}

interface LogSnapshotPage extends LogsPage {
  snapshotAt?: string
  revision?: string
  query: ListLogsQuery
  snapshotChanged: boolean
}

/** Keeps the displayed list stable until an explicit refresh, including across focus and invalidation. */
export function useLogsSnapshot(
  workspaceId: string | undefined,
  filters: LogFilters,
  options?: Pick<UseLogsListOptions, 'enabled'>
) {
  return useInfiniteQuery({
    queryKey: logKeys.snapshot(workspaceId, filters),
    queryFn: async ({ pageParam, signal }): Promise<LogSnapshotPage> => {
      const query = pageParam?.query ?? buildListQuery(workspaceId as string, filters, null)
      const result = await requestJson(listLogsContract, {
        query: {
          ...query,
          cursor: pageParam?.cursor,
          snapshotAt: pageParam?.snapshotAt ?? 'now',
          includeRevision: true,
        },
        signal,
      })
      const snapshotChanged = Boolean(pageParam && result.revision !== pageParam.revision)
      return {
        logs: snapshotChanged ? [] : result.data,
        nextCursor: snapshotChanged ? null : result.nextCursor,
        snapshotAt: result.snapshotAt,
        revision: result.revision,
        query,
        snapshotChanged,
      }
    },
    enabled: Boolean(workspaceId) && (options?.enabled ?? true),
    staleTime: LOG_SNAPSHOT_STALE_TIME,
    placeholderData: keepPreviousData,
    initialPageParam: null as LogSnapshotCursor | null,
    getNextPageParam: (lastPage): LogSnapshotCursor | undefined =>
      lastPage.nextCursor
        ? {
            cursor: lastPage.nextCursor,
            snapshotAt: lastPage.snapshotAt,
            revision: lastPage.revision,
            query: lastPage.query,
          }
        : undefined,
  })
}

/** Checks older matching rows for late visibility or sort changes, stopping once refresh is needed. */
export function useLogSnapshotUpdates(
  workspaceId: string | undefined,
  snapshot: LogSnapshotPage | undefined,
  options?: Pick<UseLogsListOptions, 'enabled'>
) {
  return useQuery({
    queryKey: logKeys.update(workspaceId, snapshot),
    queryFn: async ({ signal }) => {
      const result = await requestJson(listLogsContract, {
        query: {
          ...snapshot?.query,
          workspaceId: workspaceId as string,
          snapshotAt: snapshot?.snapshotAt,
          countOnly: true,
          includeRevision: true,
        },
        signal,
      })
      return result.revision !== snapshot?.revision
    },
    enabled: (query) =>
      Boolean(workspaceId) &&
      Boolean(snapshot?.revision) &&
      (options?.enabled ?? true) &&
      query.state.data !== true,
    initialData: false,
    staleTime: LOG_SNAPSHOT_UPDATES_STALE_TIME,
    refetchInterval: (query) => (query.state.data ? false : LOG_SNAPSHOT_UPDATES_STALE_TIME),
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

/** Polls only the count of new matching runs; it never writes to the displayed list. */
export function useNewLogCount(
  workspaceId: string | undefined,
  filters: LogFilters,
  snapshotAt: string | undefined,
  options?: Pick<UseLogsListOptions, 'enabled'>
) {
  return useQuery({
    queryKey: logKeys.newCount(workspaceId, filters, snapshotAt),
    queryFn: async ({ signal }) => {
      const result = await requestJson(listLogsContract, {
        query: {
          ...buildListQuery(workspaceId as string, filters, null),
          countOnly: true,
          startedAfter: snapshotAt,
        },
        signal,
      })
      return result.total ?? 0
    },
    enabled: Boolean(workspaceId) && Boolean(snapshotAt) && (options?.enabled ?? true),
    staleTime: NEW_LOG_COUNT_STALE_TIME,
    refetchInterval: NEW_LOG_COUNT_STALE_TIME,
  })
}

interface UseLogDetailOptions {
  enabled?: boolean
  staleTime?: number
  refetchInterval?:
    | number
    | false
    | ((query: { state: { data?: WorkflowLogDetail } }) => number | false | undefined)
}

/** A deleted or hidden log answers 404 for good, so only other failures are read again. */
function retryLogDetailRead(failureCount: number, error: unknown): boolean {
  return !(isApiClientError(error) && error.status === 404) && failureCount < 3
}

export function useLogDetail(
  logId: string | undefined,
  workspaceId: string | undefined,
  options?: UseLogDetailOptions
) {
  return useQuery({
    queryKey: logKeys.detail(workspaceId, logId),
    queryFn: ({ signal }) =>
      fetchLogDetail(logId as string, workspaceId as string, signal, 'outline'),
    enabled: Boolean(logId) && Boolean(workspaceId) && (options?.enabled ?? true),
    refetchInterval: options?.refetchInterval ?? false,
    staleTime: options?.staleTime ?? LOG_DETAIL_STALE_TIME,
    retry: retryLogDetailRead,
  })
}

const ACTIVE_RUN_DETAIL_REFRESH_MS = 3_000

/** Reads a log's detail again every few seconds while the read itself says the run is live. */
export function refetchWhileRunning(query: {
  state: { data?: WorkflowLogDetail }
}): number | false {
  return isLiveWorkflowExecutionStatus(query.state.data?.status)
    ? ACTIVE_RUN_DETAIL_REFRESH_MS
    : false
}

/** The detail with its trace span content, for a view that shows the spans whole. */
export function useFullLogDetail(
  logId: string | undefined,
  workspaceId: string | undefined,
  options?: UseLogDetailOptions
) {
  return useQuery({
    queryKey: logKeys.fullDetail(workspaceId, logId),
    queryFn: ({ signal }) => fetchLogDetail(logId as string, workspaceId as string, signal),
    enabled: Boolean(logId) && Boolean(workspaceId) && (options?.enabled ?? true),
    refetchInterval: options?.refetchInterval ?? false,
    staleTime: options?.staleTime ?? LOG_DETAIL_STALE_TIME,
    retry: retryLogDetailRead,
    // Opening a view that shows the content again tries a failed read again.
    retryOnMount: true,
  })
}

/**
 * The logs panel's detail: the outline while the panel shows no trace span content, and the full
 * detail while it does (`showsTraceContent`) or while a run preview is open on the same log
 * (`previewLogId`), so the panel and the preview share one read and one poll.
 * Only the read in use is enabled, so a running run is polled by one request at a time. The panel
 * shows whichever read is newer, and a read taking over from a newer one reads again rather than
 * step back to its own older copy.
 */
export function useLogPanelDetail(
  logId: string | undefined,
  workspaceId: string | undefined,
  options: { enabled: boolean; showsTraceContent: boolean; previewLogId?: string | null }
): { data: WorkflowLogDetail | undefined; refetch: () => Promise<unknown> } {
  const queryClient = useQueryClient()
  const readsFull =
    options.showsTraceContent || (logId !== undefined && options.previewLogId === logId)
  const outlineReadAt =
    queryClient.getQueryState(logKeys.detail(workspaceId, logId))?.dataUpdatedAt ?? 0
  const fullReadAt =
    queryClient.getQueryState(logKeys.fullDetail(workspaceId, logId))?.dataUpdatedAt ?? 0
  const outline = useLogDetail(logId, workspaceId, {
    enabled: options.enabled && !readsFull,
    refetchInterval: refetchWhileRunning,
    ...(fullReadAt > outlineReadAt ? { staleTime: 0 } : {}),
  })
  const full = useFullLogDetail(logId, workspaceId, {
    enabled: options.enabled && readsFull,
    refetchInterval: refetchWhileRunning,
    ...(outlineReadAt > fullReadAt ? { staleTime: 0 } : {}),
  })
  const active = readsFull ? full : outline
  const newest = full.dataUpdatedAt > outline.dataUpdatedAt ? full : outline
  return { data: newest.data ?? active.data, refetch: active.refetch }
}

export type LogTraceSpansState =
  | { status: 'ready'; traceSpans: WorkflowLogTraceSpans | undefined }
  | { status: 'loading' }
  | { status: 'error'; error: Error; retry: () => void }

/**
 * A log's trace spans with their content, for a view that shows it (`enabled`). Unless the log's
 * detail already holds the content, the full detail is read here: for an outline
 * (`traceSpanContentOmitted`), and for a list row whose detail has not loaded or failed to.
 * That read's content is shown only when it is at least as new as the outline beside it; an older
 * one is read again. Until then the view shows it loading, or failed with a retry, never an old
 * trace or spans that look empty. Never polls: the view that owns the log keeps it current.
 */
export function useLogTraceSpans(
  log: Pick<WorkflowLogRow, 'id' | 'executionData'> | null | undefined,
  workspaceId: string | undefined,
  enabled: boolean
): LogTraceSpansState {
  const queryClient = useQueryClient()
  const readsContent =
    log?.executionData === undefined || log.executionData.traceSpanContentOmitted === true
  const outlineReadAt =
    queryClient.getQueryState(logKeys.detail(workspaceId, log?.id))?.dataUpdatedAt ?? 0
  const fullReadAt =
    queryClient.getQueryState(logKeys.fullDetail(workspaceId, log?.id))?.dataUpdatedAt ?? 0
  const query = useFullLogDetail(log?.id, workspaceId, { enabled: enabled && readsContent })
  const isBehindOutline =
    enabled &&
    readsContent &&
    fullReadAt > 0 &&
    fullReadAt < outlineReadAt &&
    !query.isFetching &&
    !query.isError
  const { refetch } = query
  // The outline can move on while the full read is already shown (a refresh, an invalidation, a
  // hover read), which no query option refetches for: read the full detail again to catch up.
  useEffect(() => {
    if (isBehindOutline) void refetch()
  }, [isBehindOutline, refetch])
  if (!readsContent) return { status: 'ready', traceSpans: log?.executionData?.traceSpans }
  if (query.data && query.dataUpdatedAt >= outlineReadAt) {
    return { status: 'ready', traceSpans: query.data.executionData?.traceSpans }
  }
  if (query.error && !query.isFetching) {
    return { status: 'error', error: toError(query.error), retry: () => void query.refetch() }
  }
  return { status: 'loading' }
}

type WorkflowLogTraceSpans = NonNullable<WorkflowLogDetail['executionData']>['traceSpans']

async function fetchLogByExecutionId(
  workspaceId: string,
  executionId: string,
  signal?: AbortSignal
): Promise<WorkflowLogDetail> {
  const { data } = await requestJson(getLogByExecutionIdContract, {
    params: { executionId },
    query: { workspaceId },
    signal,
  })
  return data
}

export function useLogByExecutionId(
  workspaceId: string | undefined,
  executionId: string | null | undefined
) {
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: logKeys.byExecution(workspaceId, executionId ?? undefined),
    queryFn: async ({ signal }) => {
      const data = await fetchLogByExecutionId(workspaceId as string, executionId as string, signal)
      queryClient.setQueryData(logKeys.detail(workspaceId, data.id), data)
      return data
    },
    enabled: Boolean(workspaceId) && Boolean(executionId),
    staleTime: LOG_BY_EXECUTION_STALE_TIME,
  })
}

async function pollForTerminalExecution(params: {
  queryClient: QueryClient
  workspaceId: string
  executionId: string
}): Promise<void> {
  const { queryClient, workspaceId, executionId } = params
  let lastPollingError: unknown

  for (let attempt = 0; attempt < CANCELLATION_POLL_ATTEMPTS; attempt++) {
    let detail: WorkflowLogDetail | undefined
    try {
      detail = await fetchLogByExecutionId(workspaceId, executionId)
      lastPollingError = undefined
    } catch (error) {
      lastPollingError = error
    }

    if (detail) {
      queryClient.setQueryData(logKeys.byExecution(workspaceId, executionId), detail)
      queryClient.setQueryData(logKeys.detail(workspaceId, detail.id), detail)
      const confirmedDetail = detail
      /** Reconcile the acted-on row without inserting new runs into a manual snapshot. */
      queryClient.setQueriesData<InfiniteData<LogsPage>>({ queryKey: logKeys.lists() }, (old) => {
        if (!old) return old
        return {
          ...old,
          pages: old.pages.map((page) => ({
            ...page,
            logs: page.logs.map((log) =>
              log.executionId === executionId
                ? {
                    ...log,
                    status: confirmedDetail.status,
                    level: confirmedDetail.level,
                    duration: confirmedDetail.duration,
                    cost: confirmedDetail.cost,
                    pauseSummary: confirmedDetail.pauseSummary,
                    hasPendingPause: confirmedDetail.hasPendingPause,
                  }
                : log
            ),
          })),
        }
      })
    }

    await queryClient.invalidateQueries({ queryKey: logKeys.lists(), refetchType: 'active' })
    if (detail?.status === 'cancelled') return
    if (detail?.status === 'completed' || detail?.status === 'failed') {
      throw new Error(`Run ${detail.status} before it could be stopped`)
    }
    if (attempt < CANCELLATION_POLL_ATTEMPTS - 1) {
      await sleep(CANCELLATION_POLL_INTERVAL_MS)
    }
  }

  if (lastPollingError) {
    throw new Error(
      `Failed to confirm that the run stopped: ${getErrorMessage(lastPollingError, 'log lookup failed')}`
    )
  }
  throw new Error('Stop requested, but the run may still be running')
}

export function prefetchLogDetail(queryClient: QueryClient, logId: string, workspaceId: string) {
  prefetchQueryOnIntent(queryClient, {
    queryKey: logKeys.detail(workspaceId, logId),
    queryFn: ({ signal }) => fetchLogDetail(logId, workspaceId, signal, 'outline'),
    staleTime: LOG_DETAIL_STALE_TIME,
  })
}

async function fetchDashboardStats(
  workspaceId: string,
  filters: Omit<LogFilters, 'limit' | 'sortBy' | 'sortOrder'>,
  signal?: AbortSignal
): Promise<DashboardStatsResponse> {
  const params = new URLSearchParams()
  applyFilterParams(params, filters)

  return requestJson(getDashboardStatsContract, {
    query: {
      workspaceId,
      ...Object.fromEntries(params.entries()),
    },
    signal,
  })
}

interface UseDashboardStatsOptions {
  enabled?: boolean
  refetchInterval?: number | false
}

export function useDashboardStats(
  workspaceId: string | undefined,
  filters: Omit<LogFilters, 'limit' | 'sortBy' | 'sortOrder'>,
  options?: UseDashboardStatsOptions
) {
  return useQuery({
    queryKey: logKeys.stat(workspaceId, filters),
    queryFn: ({ signal }) => fetchDashboardStats(workspaceId as string, filters, signal),
    enabled: Boolean(workspaceId) && (options?.enabled ?? true),
    refetchInterval: options?.refetchInterval ?? false,
    staleTime: LOG_DASHBOARD_STATS_STALE_TIME,
    placeholderData: keepPreviousData,
  })
}

export type { ExecutionSnapshotData }

async function fetchExecutionSnapshot(
  executionId: string,
  signal?: AbortSignal
): Promise<ExecutionSnapshotData> {
  const data = await requestJson(getExecutionSnapshotContract, {
    params: { executionId },
    signal,
  })
  if (!data) {
    throw new Error('No execution snapshot data returned')
  }

  return data
}

export function useExecutionSnapshot(executionId: string | undefined) {
  return useQuery({
    queryKey: logKeys.executionSnapshot(executionId),
    queryFn: ({ signal }) => fetchExecutionSnapshot(executionId as string, signal),
    enabled: Boolean(executionId),
    staleTime: EXECUTION_SNAPSHOT_STALE_TIME,
  })
}

export function useCancelExecution(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      workflowId,
      executionId,
    }: {
      workflowId: string
      executionId: string
    }) => {
      const data = await requestJson(cancelWorkflowExecutionContract, {
        params: { id: workflowId, executionId },
      })
      if (!data.success) {
        throw new Error('Failed to confirm that the run stopped')
      }
      await pollForTerminalExecution({ queryClient, workspaceId, executionId })
      return data
    },
    onMutate: async ({ executionId }) => {
      await queryClient.cancelQueries({ queryKey: logKeys.lists() })

      const previousQueries = queryClient.getQueriesData<InfiniteData<LogsPage>>({
        queryKey: logKeys.lists(),
      })

      let affectedLogId: string | null = null
      queryClient.setQueriesData<InfiniteData<LogsPage>>({ queryKey: logKeys.lists() }, (old) => {
        if (!old) return old
        return {
          ...old,
          pages: old.pages.map((page) => ({
            ...page,
            logs: page.logs.map((log) => {
              if (log.executionId !== executionId) return log
              affectedLogId = log.id
              return { ...log, status: 'cancelling' }
            }),
          })),
        }
      })

      /** The outline and the full read of the run's detail, each restored on its own. */
      const previousDetails = affectedLogId
        ? queryClient.getQueriesData<WorkflowLogDetail>({
            queryKey: logKeys.detail(workspaceId, affectedLogId),
          })
        : []
      for (const [queryKey, detail] of previousDetails) {
        if (detail) queryClient.setQueryData(queryKey, { ...detail, status: 'cancelling' })
      }

      return { previousQueries, previousDetails }
    },
    onError: (_err, { executionId }, context) => {
      for (const [queryKey, data] of context?.previousQueries ?? []) {
        const previousLog = data?.pages
          .find((page) => page.logs.some((log) => log.executionId === executionId))
          ?.logs.find((log) => log.executionId === executionId)
        if (!previousLog) continue
        queryClient.setQueryData<InfiniteData<LogsPage>>(queryKey, (current) => {
          if (!current) return current
          return {
            ...current,
            pages: current.pages.map((page) => ({
              ...page,
              logs: page.logs.map((log) =>
                log.executionId === executionId && log.status === 'cancelling' ? previousLog : log
              ),
            })),
          }
        })
      }
      for (const [queryKey, previousDetail] of context?.previousDetails ?? []) {
        if (!previousDetail) continue
        queryClient.setQueryData<WorkflowLogDetail>(queryKey, (current) =>
          current?.status === 'cancelling' ? previousDetail : current
        )
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: logKeys.lists() })
      queryClient.invalidateQueries({ queryKey: logKeys.details() })
      queryClient.invalidateQueries({ queryKey: logKeys.byExecutionAll() })
      queryClient.invalidateQueries({ queryKey: logKeys.stats() })
    },
  })
}

interface UsePurgeLogsOptions {
  /** Reloads the log list, which invalidation does not. The mutation stays pending until it ends. */
  refreshLogs: () => Promise<void>
}

/**
 * Purges runs in batches of what one request takes. When a later batch fails, its runs are returned
 * as failed, so the caller still learns which logs the earlier ones deleted. Any cached log read may
 * hold a purged run, so the ones no view shows are dropped and the ones in view are read again.
 */
export function usePurgeLogs(workspaceId: string, { refreshLogs }: UsePurgeLogsOptions) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (runIds: string[]) => {
      const results: PurgedRun[] = []
      for (const chunk of chunkArray(runIds, PURGE_LOGS_MAX_RUNS)) {
        try {
          const response = await requestJson(purgeLogsContract, {
            body: { workspaceId, runIds: chunk },
          })
          results.push(...response.results)
        } catch (error) {
          if (results.length === 0) throw error
          const message = getErrorMessage(error, 'The request failed.')
          for (const runId of chunk) {
            results.push({
              runId,
              outcome: 'failed',
              message,
              customBlockRunCount: 0,
              keptValueCount: 0,
            })
          }
        }
      }
      return results
    },
    onSettled: async () => {
      await refreshLogs()
      queryClient.removeQueries({ queryKey: logKeys.all, type: 'inactive' })
      queryClient.invalidateQueries({ queryKey: logKeys.executionSnapshots() })
      queryClient.invalidateQueries({ queryKey: logKeys.lists() })
      queryClient.invalidateQueries({ queryKey: logKeys.details() })
      queryClient.invalidateQueries({ queryKey: logKeys.byExecutionAll() })
      queryClient.invalidateQueries({ queryKey: logKeys.stats() })
    },
  })
}

export function useRetryExecution() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      workflowId,
      executionId,
    }: {
      workflowId: string
      executionId: string
    }) => {
      // boundary-raw-fetch: stream response, body is a ReadableStream consumed one chunk at a time
      const res = await fetch(`/api/workflows/${workflowId}/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inputFromExecutionId: executionId,
          triggerType: 'manual',
          stream: true,
        }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to retry execution')
      }
      const reader = res.body?.getReader()
      if (reader) {
        await reader.read()
        reader.cancel()
      }
      return { started: true }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: logKeys.lists() })
      queryClient.invalidateQueries({ queryKey: logKeys.details() })
      queryClient.invalidateQueries({ queryKey: logKeys.byExecutionAll() })
      queryClient.invalidateQueries({ queryKey: logKeys.stats() })
    },
  })
}
