'use client'

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react'
import {
  Button,
  Calendar,
  ChipCombobox,
  cn,
  type ComboboxOption,
  Library,
  OverflowText,
  Popover,
  PopoverAnchor,
  PopoverContent,
  toast,
} from '@sim/emcn'
import { Download, Workflow } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { formatDuration } from '@sim/utils/formatting'
import { useQueryClient } from '@tanstack/react-query'
import { useParams } from 'next/navigation'
import { useQueryState } from 'nuqs'
import type { WorkflowLogRow, WorkflowLogSummary } from '@/lib/api/contracts/logs'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'
import { getContextMenuPosition } from '@/lib/core/utils/context-menu'
import { formatDateShort } from '@/lib/core/utils/date-display'
import {
  getEndDateFromTimeRange,
  getStartDateFromTimeRange,
  hasActiveFilters,
} from '@/lib/logs/filters'
import { getTriggerOptions } from '@/lib/logs/get-trigger-options'
import { type ParsedFilter, parseQuery, queryToApiParams } from '@/lib/logs/query-parser'
import {
  type FolderData,
  SearchSuggestions,
  type TriggerData,
  type WorkflowData,
} from '@/lib/logs/search-suggestions'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { ResourceActionBar } from '@/app/workspace/[workspaceId]/components/resource/components/action-bar'
import { LogsEmptyState } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state'
import type { ResourceAction } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import type {
  FilterTag,
  SearchConfig,
  SortConfig,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import { isResourceListEmpty } from '@/app/workspace/[workspaceId]/components/resource/is-resource-list-empty'
import type {
  ResourceColumn,
  ResourceRow,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  Resource,
  type ResourceTableHandle,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import { useResourceRowSelection } from '@/app/workspace/[workspaceId]/components/resource/use-resource-row-selection'
import { getLogsRefreshAction } from '@/app/workspace/[workspaceId]/logs/components/log-refresh-action'
import { useLogFilters } from '@/app/workspace/[workspaceId]/logs/hooks/use-log-filters'
import { useSearchState } from '@/app/workspace/[workspaceId]/logs/hooks/use-search-state'
import {
  executionIdParam,
  executionIdWriteOptions,
  logDetailsTabParam,
  logDetailsTabUrlKeys,
  logFilterUrlKeys,
  logSortParams,
} from '@/app/workspace/[workspaceId]/logs/search-params'
import type { Suggestion } from '@/app/workspace/[workspaceId]/logs/types'
import { useRegisterGlobalCommands } from '@/app/workspace/[workspaceId]/providers/global-commands-provider'
import { useWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { getBlockDisplay } from '@/blocks/display'
import { useFolderMap, useFolders } from '@/hooks/queries/folders'
import {
  prefetchLogDetail,
  useCancelExecution,
  useDashboardStats,
  useLogByExecutionId,
  useLogPanelDetail,
  useLogSnapshotUpdates,
  useLogsSnapshot,
  useNewLogCount,
  useRetryExecution,
} from '@/hooks/queries/logs'
import { useWorkflowMap, useWorkflows } from '@/hooks/queries/workflows'
import { useDebounce } from '@/hooks/use-debounce'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { useUrlSort } from '@/hooks/use-url-sort'
import { useFilterStore } from '@/stores/logs/filters/store'
import { CORE_TRIGGER_TYPES } from '@/stores/logs/filters/types'
import { Dashboard, LogDetails, LogRowContextMenu, PurgeLogsModal, RunPreview } from './components'
import {
  formatDate,
  getDisplayStatus,
  getLogWorkflowLabel,
  type LogStatus,
  parseDuration,
  resolveLogWorkflowId,
  STATUS_CONFIG,
  StatusBadge,
  TriggerBadge,
  workflowEditorPath,
} from './utils'

const LOGS_PER_PAGE = 50 as const
const LIVE_REFRESH_INTERVAL_MS = 10_000 as const
/**
 * How long a row stepped to by keyboard stays selected before its detail is read, so stepping
 * through rows reads only the row the user stops on.
 */
const STEPPED_DETAIL_SETTLE_MS = 250
/**
 * How long after the pointer enters a row its detail is prefetched; a sweep across rows reads only
 * the last row it entered.
 */
const HOVER_PREFETCH_DWELL_MS = 150

const LOG_COLUMNS: ResourceColumn[] = [
  { id: 'workflow', header: 'Workflow' },
  { id: 'date', header: 'Date' },
  { id: 'status', header: 'Status' },
  { id: 'cost', header: 'Cost' },
  { id: 'trigger', header: 'Trigger' },
  { id: 'duration', header: 'Duration' },
]

const LOG_COLUMNS_WITHOUT_COST = LOG_COLUMNS.filter((column) => column.id !== 'cost')

interface LogSelectionState {
  selectedLogId: string | null
  isSidebarOpen: boolean
  /** Whether the selection was last moved by keyboard stepping rather than opened directly. */
  isStepping: boolean
}

type LogSelectionAction =
  | { type: 'TOGGLE_LOG'; logId: string }
  | { type: 'SELECT_LOG'; logId: string }
  | { type: 'CLOSE_SIDEBAR' }
  | { type: 'TOGGLE_SIDEBAR' }

function logSelectionReducer(
  state: LogSelectionState,
  action: LogSelectionAction
): LogSelectionState {
  switch (action.type) {
    case 'TOGGLE_LOG':
      if (state.selectedLogId === action.logId && state.isSidebarOpen) {
        return { selectedLogId: null, isSidebarOpen: false, isStepping: false }
      }
      return { selectedLogId: action.logId, isSidebarOpen: true, isStepping: false }
    case 'SELECT_LOG':
      return { ...state, selectedLogId: action.logId, isStepping: true }
    case 'CLOSE_SIDEBAR':
      return { selectedLogId: null, isSidebarOpen: false, isStepping: false }
    case 'TOGGLE_SIDEBAR':
      return state.selectedLogId
        ? { ...state, isSidebarOpen: !state.isSidebarOpen, isStepping: false }
        : state
    default:
      return state
  }
}

const TIME_RANGE_OPTIONS: ComboboxOption[] = [
  { value: 'All time', label: 'All time' },
  { value: 'Past 30 minutes', label: 'Past 30 minutes' },
  { value: 'Past hour', label: 'Past hour' },
  { value: 'Past 6 hours', label: 'Past 6 hours' },
  { value: 'Past 12 hours', label: 'Past 12 hours' },
  { value: 'Past 24 hours', label: 'Past 24 hours' },
  { value: 'Past 3 days', label: 'Past 3 days' },
  { value: 'Past 7 days', label: 'Past 7 days' },
  { value: 'Past 14 days', label: 'Past 14 days' },
  { value: 'Past 30 days', label: 'Past 30 days' },
  { value: 'Custom range', label: 'Custom range' },
] as const

const colorIconCache = new Map<string, React.ComponentType<{ className?: string }>>()

function getColorIcon(color: string): React.ComponentType<{ className?: string }> {
  const cached = colorIconCache.get(color)
  if (cached) return cached

  const ColorIcon = ({ className }: { className?: string }) => (
    <div
      className={cn(className, 'shrink-0 rounded-[3px]')}
      style={{
        backgroundColor: color,
        width: 10,
        height: 10,
      }}
    />
  )
  ColorIcon.displayName = `ColorIcon(${color})`
  colorIconCache.set(color, ColorIcon)
  return ColorIcon
}

function WorkflowOptionIcon({ className }: { className?: string }) {
  return <Workflow className={cn(className, 'shrink-0 text-[var(--text-icon)]')} />
}

function getTriggerIcon(
  triggerType: string
): React.ComponentType<{ className?: string }> | undefined {
  if ((CORE_TRIGGER_TYPES as readonly string[]).includes(triggerType)) return undefined
  const block = getBlockDisplay(triggerType)
  if (!block?.icon) return undefined
  const BlockIcon = block.icon
  const TriggerIcon = ({ className }: { className?: string }) => (
    <BlockIcon className={cn(className, 'shrink-0')} style={{ width: 12, height: 12 }} />
  )
  TriggerIcon.displayName = `TriggerIcon(${triggerType})`
  return TriggerIcon
}

/**
 * Logs page component displaying workflow execution history.
 * Supports filtering, search, live updates, and detailed log inspection.
 * @returns The logs page view with table and sidebar details
 */
export default function Logs() {
  const params = useParams()
  const workspaceId = params.workspaceId as string

  const {
    timeRange,
    startDate,
    endDate,
    level,
    workflowIds,
    folderIds,
    setWorkflowIds,
    searchQuery: urlSearchQuery,
    setSearchQuery: setUrlSearchQuery,
    triggers,
    resetFilters,
    setLevel,
    setFolderIds,
    setTriggers,
    setTimeRange,
    clearDateRange,
  } = useLogFilters()

  const viewMode = useFilterStore((s) => s.viewMode)
  const setViewMode = useFilterStore((s) => s.setViewMode)
  const isDashboardView = viewMode === 'dashboard'

  const [{ selectedLogId, isSidebarOpen, isStepping }, dispatch] = useReducer(logSelectionReducer, {
    selectedLogId: null,
    isSidebarOpen: false,
    isStepping: false,
  })
  const settledLogId = useDebounce(selectedLogId, STEPPED_DETAIL_SETTLE_MS)

  const [executionId, setExecutionId] = useQueryState(executionIdParam.key, executionIdParam.parser)
  const [pendingExecutionId, setPendingExecutionId] = useState<string | null>(() => executionId)

  /**
   * The log-details `tab` param is owned/written by the details panel, but the
   * orchestrator must clear it when the panel closes so a lingering `?tab=trace`
   * never carries over to the next log opened from the list.
   */
  const [logDetailsTab, setLogDetailsTab] = useQueryState(logDetailsTabParam.key, {
    ...logDetailsTabParam.parser,
    ...logDetailsTabUrlKeys,
  })

  /**
   * `urlSearchQuery` is the instant nuqs value (its URL write is debounced inside
   * `useLogFilters`); the query/filtering still debounce off it to avoid
   * per-keystroke fetches. The raw value is written to the URL, so trim here on
   * read — the server keeps receiving a trimmed query.
   */
  const debouncedSearchQuery = useDebounce(urlSearchQuery, SEARCH_DEBOUNCE_MS).trim()

  const [isExporting, setIsExporting] = useState(false)
  const logsRef = useRef<WorkflowLogSummary[]>([])
  const selectedLogIndexRef = useRef(-1)
  const selectedLogIdRef = useRef<string | null>(null)
  const isSidebarOpenRef = useRef(false)
  const isPurgeOpenRef = useRef(false)
  const shouldScrollIntoViewRef = useRef(false)
  const resourceTableRef = useRef<ResourceTableHandle>(null)
  const activeViewRefetchRef = useRef<() => Promise<unknown>>(async () => {})
  const activeLogRefetchRef = useRef<() => void>(() => {})
  const activeLogTabRef = useRef<string>('overview')
  const logsQueryRef = useRef({ isFetching: false, hasNextPage: false, fetchNextPage: () => {} })

  /**
   * URL-backed sort (`sort` + `dir`). The defaults match the server's default
   * ordering, so a clean URL means "no active sort" and clearing the sort
   * writes the defaults back (which `clearOnDefault` strips from the URL).
   */
  const {
    sort: sortBy,
    dir: sortOrder,
    activeSort,
    onSort,
    onClear: onClearSort,
  } = useUrlSort(logSortParams, logFilterUrlKeys)
  const userPermissions = useUserPermissionsContext()
  const { isCapabilityAllowed } = usePermissionConfig()
  const canExport = isCapabilityAllowed('logs.export')
  const canViewCost = isCapabilityAllowed('logs.cost')
  const canPurge = useWorkspaceHostContext().viewer.isHostOrganizationAdmin

  const [contextMenuOpen, setContextMenuOpen] = useState(false)
  const [contextMenuPosition, setContextMenuPosition] = useState({ x: 0, y: 0 })
  const [contextMenuLog, setContextMenuLog] = useState<WorkflowLogSummary | null>(null)

  const [previewLogId, setPreviewLogId] = useState<string | null>(null)
  const [isPurgeOpen, setIsPurgeOpen] = useState(false)
  const [purgeRunIds, setPurgeRunIds] = useState<string[]>([])

  const queryClient = useQueryClient()

  const [isExecutionSnapshotOpen, setIsExecutionSnapshotOpen] = useState(false)
  const selectedDetailQuery = useLogPanelDetail(selectedLogId ?? undefined, workspaceId, {
    enabled: isSidebarOpen && (!isStepping || settledLogId === selectedLogId),
    showsTraceContent:
      isCapabilityAllowed('logs.trace_spans') &&
      (logDetailsTab === 'trace' || isExecutionSnapshotOpen),
    previewLogId,
  })

  const logFilters = useMemo(
    () => ({
      timeRange,
      startDate,
      endDate,
      level,
      workflowIds,
      folderIds,
      triggers,
      searchQuery: debouncedSearchQuery,
      limit: LOGS_PER_PAGE,
      sortBy,
      sortOrder,
    }),
    [
      timeRange,
      startDate,
      endDate,
      level,
      workflowIds,
      folderIds,
      triggers,
      debouncedSearchQuery,
      sortBy,
      sortOrder,
    ]
  )

  const logsQuery = useLogsSnapshot(workspaceId, logFilters, {
    enabled: !isDashboardView || isSidebarOpen,
  })
  const newLogsQuery = useNewLogCount(
    workspaceId,
    logFilters,
    logsQuery.isPlaceholderData ? undefined : logsQuery.data?.pages[0]?.snapshotAt,
    { enabled: !isDashboardView }
  )
  const newLogCount = newLogsQuery.data ?? 0
  const hasChangedPage = logsQuery.data?.pages.some((page) => page.snapshotChanged) === true
  const snapshotUpdatesQuery = useLogSnapshotUpdates(
    workspaceId,
    logsQuery.isPlaceholderData ? undefined : logsQuery.data?.pages[0],
    { enabled: !isDashboardView && newLogCount === 0 && !hasChangedPage }
  )
  const hasSnapshotUpdates = snapshotUpdatesQuery.data || hasChangedPage

  const dashboardFilters = useMemo(
    () => ({
      timeRange,
      startDate,
      endDate,
      level,
      workflowIds,
      folderIds,
      triggers,
      searchQuery: debouncedSearchQuery,
    }),
    [timeRange, startDate, endDate, level, workflowIds, folderIds, triggers, debouncedSearchQuery]
  )

  const dashboardStatsQuery = useDashboardStats(workspaceId, dashboardFilters, {
    enabled: isDashboardView,
    refetchInterval: LIVE_REFRESH_INTERVAL_MS,
  })

  const logs = useMemo(() => {
    return logsQuery.data?.pages?.flatMap((page) => page.logs) ?? []
  }, [logsQuery.data?.pages])

  const selectedLogIndex = selectedLogId ? logs.findIndex((l) => l.id === selectedLogId) : -1
  const selectedLogFromList = selectedLogIndex >= 0 ? logs[selectedLogIndex] : null
  const selectedLog = selectedDetailQuery.data ?? selectedLogFromList ?? null

  const hoverPrefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const handleLogHover = useCallback(
    (rowId: string) => {
      if (hoverPrefetchTimerRef.current) clearTimeout(hoverPrefetchTimerRef.current)
      // The open row is already read by the panel, in whichever shape it shows.
      if (rowId === selectedLogIdRef.current && isSidebarOpenRef.current) return
      hoverPrefetchTimerRef.current = setTimeout(() => {
        hoverPrefetchTimerRef.current = null
        prefetchLogDetail(queryClient, rowId, workspaceId)
      }, HOVER_PREFETCH_DWELL_MS)
    },
    [queryClient, workspaceId]
  )
  useEffect(
    () => () => {
      if (hoverPrefetchTimerRef.current) clearTimeout(hoverPrefetchTimerRef.current)
    },
    []
  )

  useFolders(workspaceId)

  logsRef.current = logs
  selectedLogIndexRef.current = selectedLogIndex
  selectedLogIdRef.current = selectedLogId
  isSidebarOpenRef.current = isSidebarOpen
  isPurgeOpenRef.current = isPurgeOpen
  activeViewRefetchRef.current = () =>
    Promise.all([
      ...(isDashboardView ? [dashboardStatsQuery.refetch({ throwOnError: true })] : []),
      ...(!isDashboardView || isSidebarOpen ? [logsQuery.refetch({ throwOnError: true })] : []),
    ])
  activeLogRefetchRef.current = selectedDetailQuery.refetch
  logsQueryRef.current = {
    isFetching: logsQuery.isFetching,
    hasNextPage: logsQuery.hasNextPage ?? false,
    fetchNextPage: logsQuery.fetchNextPage,
  }

  const deepLinkQuery = useLogByExecutionId(workspaceId, pendingExecutionId)

  useEffect(() => {
    if (!pendingExecutionId) return
    const resolvedId = deepLinkQuery.data?.id
    if (resolvedId) {
      dispatch({ type: 'TOGGLE_LOG', logId: resolvedId })
      setPendingExecutionId(null)
    } else if (deepLinkQuery.isError) {
      setPendingExecutionId(null)
    }
  }, [pendingExecutionId, deepLinkQuery.data, deepLinkQuery.isError])

  /**
   * The single write path for user-driven `executionId` changes. Cancels any
   * in-flight deep-link resolution first — an explicit interaction supersedes
   * it, otherwise the resolved row would open over the user's selection and
   * leave the URL pointing at a different run than the panel shows.
   */
  const writeExecutionId = useCallback(
    (value: string | null) => {
      setPendingExecutionId(null)
      void setExecutionId(value, executionIdWriteOptions)
    },
    [setExecutionId]
  )

  /**
   * Mirrors the reducer's TOGGLE_LOG branch: clicking the already-open row
   * closes the sidebar (strip `executionId`); any other click opens the row
   * (sync `executionId` to it so the URL always deep-links the open run).
   */
  const handleLogClick = useCallback(
    (rowId: string) => {
      const opens = !(selectedLogIdRef.current === rowId && isSidebarOpenRef.current)
      dispatch({ type: 'TOGGLE_LOG', logId: rowId })
      if (opens) {
        const log = logsRef.current.find((l) => l.id === rowId)
        writeExecutionId(log?.executionId ?? null)
      } else {
        writeExecutionId(null)
      }
    },
    [writeExecutionId]
  )

  const handleNavigateNext = useCallback(() => {
    const idx = selectedLogIndexRef.current
    const currentLogs = logsRef.current
    if (idx >= 0 && idx < currentLogs.length - 1) {
      const nextLog = currentLogs[idx + 1]
      shouldScrollIntoViewRef.current = true
      dispatch({ type: 'SELECT_LOG', logId: nextLog.id })
      if (isSidebarOpenRef.current) {
        writeExecutionId(nextLog.executionId ?? null)
      }
    }
  }, [writeExecutionId])

  const handleNavigatePrev = useCallback(() => {
    const idx = selectedLogIndexRef.current
    if (idx > 0) {
      const prevLog = logsRef.current[idx - 1]
      shouldScrollIntoViewRef.current = true
      dispatch({ type: 'SELECT_LOG', logId: prevLog.id })
      if (isSidebarOpenRef.current) {
        writeExecutionId(prevLog.executionId ?? null)
      }
    }
  }, [writeExecutionId])

  const handleCloseSidebar = useCallback(() => {
    dispatch({ type: 'CLOSE_SIDEBAR' })
    writeExecutionId(null)
    activeLogTabRef.current = 'overview'
  }, [writeExecutionId])

  /**
   * Strip the `tab` param and close the run snapshot whenever the detail panel transitions from
   * open to closed — by the X button, toggling the same row, or the keyboard — so
   * reopening another log starts on overview rather than inheriting the closed
   * log's tab. Guarded on a prior-open ref so an initial deep-linked `?tab=` is
   * preserved (the panel isn't open yet on first mount).
   */
  const wasSidebarOpenRef = useRef(false)
  useEffect(() => {
    if (isSidebarOpen) {
      wasSidebarOpenRef.current = true
    } else if (wasSidebarOpenRef.current) {
      wasSidebarOpenRef.current = false
      setLogDetailsTab(null)
      setIsExecutionSnapshotOpen(false)
    }
  }, [isSidebarOpen, setLogDetailsTab])

  const handleActiveTabChange = useCallback((tab: string) => {
    activeLogTabRef.current = tab
  }, [])

  const handleLogContextMenu = useCallback(
    (e: React.MouseEvent, rowId: string) => {
      e.preventDefault()
      const log = logs.find((l) => l.id === rowId) ?? null
      setContextMenuPosition(getContextMenuPosition(e))
      setContextMenuLog(log)
      setContextMenuOpen(true)
    },
    [logs]
  )

  const handleCopyExecutionId = useCallback(() => {
    if (contextMenuLog?.executionId) {
      navigator.clipboard.writeText(contextMenuLog.executionId).catch(() => {})
    }
  }, [contextMenuLog])

  const handleCopyLink = useCallback(() => {
    if (contextMenuLog?.executionId) {
      const url = `${window.location.origin}/workspace/${workspaceId}/logs?executionId=${contextMenuLog.executionId}`
      navigator.clipboard.writeText(url).catch(() => {})
    }
  }, [contextMenuLog, workspaceId])

  const handleOpenWorkflow = useCallback(() => {
    const wfId = contextMenuLog ? resolveLogWorkflowId(contextMenuLog) : null
    if (wfId) {
      window.open(workflowEditorPath(workspaceId, wfId), '_blank')
    }
  }, [contextMenuLog, workspaceId])

  const handleToggleWorkflowFilter = useCallback(() => {
    const wfId = contextMenuLog?.workflow?.id || contextMenuLog?.workflowId
    if (!wfId) return

    if (workflowIds.length === 1 && workflowIds[0] === wfId) {
      setWorkflowIds([])
    } else {
      setWorkflowIds([wfId])
    }
  }, [contextMenuLog, workflowIds, setWorkflowIds])

  /**
   * `resetFilters()` already clears `search` (sets it to null), so no separate
   * search reset is needed here.
   */
  const handleClearAllFilters = useCallback(() => {
    resetFilters()
  }, [resetFilters])

  const handleOpenPreview = useCallback(() => {
    if (contextMenuLog?.id) {
      setPreviewLogId(contextMenuLog.id)
    }
  }, [contextMenuLog])

  const cancelExecution = useCancelExecution(workspaceId)
  const retryExecution = useRetryExecution()

  const handleCancelExecution = useCallback(async () => {
    const workflowId = contextMenuLog?.workflow?.id || contextMenuLog?.workflowId
    const executionId = contextMenuLog?.executionId
    if (!userPermissions.canEdit || !workflowId || !executionId) return

    try {
      await cancelExecution.mutateAsync({ workflowId, executionId })
      toast.success('Run stopped')
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to stop run'))
    }
  }, [contextMenuLog, userPermissions.canEdit])

  const retryLog = useCallback(async (log: WorkflowLogRow | null) => {
    const workflowId = log?.workflow?.id || log?.workflowId
    const executionId = log?.executionId
    if (!workflowId || !executionId) return

    try {
      await retryExecution.mutateAsync({ workflowId, executionId })
      toast.success('Retry started')
    } catch {
      toast.error('Failed to retry run')
    }
  }, [])

  const handleRetryExecution = useCallback(() => {
    retryLog(contextMenuLog)
  }, [contextMenuLog, retryLog])

  const handleRetrySidebarExecution = useCallback(() => {
    retryLog(selectedLog)
  }, [selectedLog, retryLog])

  const contextMenuWorkflowId = contextMenuLog?.workflow?.id || contextMenuLog?.workflowId
  const isFilteredByThisWorkflow = Boolean(
    contextMenuWorkflowId && workflowIds.length === 1 && workflowIds[0] === contextMenuWorkflowId
  )

  const filtersActive = hasActiveFilters({
    timeRange,
    level,
    workflowIds,
    folderIds,
    triggers,
    searchQuery: debouncedSearchQuery,
  })

  useEffect(() => {
    if (!selectedLogId || !shouldScrollIntoViewRef.current) return
    shouldScrollIntoViewRef.current = false
    // Route through the virtualizer; a querySelector would miss windowed-out rows.
    resourceTableRef.current?.scrollToRow(selectedLogId)
  }, [selectedLogId, selectedLogIndex])

  const effectiveSidebarOpen =
    isSidebarOpen && (selectedLogIndex !== -1 || !!selectedDetailQuery.data)

  const refreshActiveView = useCallback(async () => {
    try {
      await activeViewRefetchRef.current()
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to refresh logs'))
    }
  }, [])

  const handleRefresh = useCallback(async () => {
    if (selectedLogIdRef.current && isSidebarOpenRef.current) {
      activeLogRefetchRef.current()
    }
    await refreshActiveView()
  }, [refreshActiveView])

  const isVisuallyRefreshing = isDashboardView
    ? dashboardStatsQuery.isFetching || (isSidebarOpen && logsQuery.isFetching)
    : logsQuery.isFetching

  const handleExport = useCallback(async () => {
    setIsExporting(true)
    try {
      const params = new URLSearchParams()
      params.set('workspaceId', workspaceId)
      if (level !== 'all') params.set('level', level)
      if (triggers.length > 0) params.set('triggers', triggers.join(','))
      if (workflowIds.length > 0) params.set('workflowIds', workflowIds.join(','))
      if (folderIds.length > 0) params.set('folderIds', folderIds.join(','))

      const computedStartDate = getStartDateFromTimeRange(timeRange, startDate)
      if (computedStartDate) {
        params.set('startDate', computedStartDate.toISOString())
      }

      const computedEndDate = getEndDateFromTimeRange(timeRange, endDate)
      if (computedEndDate) {
        params.set('endDate', computedEndDate.toISOString())
      }

      const parsed = parseQuery(debouncedSearchQuery)
      const extra = queryToApiParams(parsed)
      Object.entries(extra).forEach(([k, v]) => params.set(k, v))

      const url = `/api/logs/export?${params.toString()}`
      const a = document.createElement('a')
      a.href = url
      a.download = 'logs_export.csv'
      document.body.appendChild(a)
      a.click()
      a.remove()
    } finally {
      setIsExporting(false)
    }
  }, [
    workspaceId,
    level,
    triggers,
    workflowIds,
    folderIds,
    timeRange,
    startDate,
    endDate,
    debouncedSearchQuery,
  ])

  useRegisterGlobalCommands(() => [
    { id: 'logs-refresh', handler: () => handleRefresh() },
    { id: 'logs-export', handler: () => void handleExport() },
    { id: 'logs-show-dashboard', handler: () => setViewMode('dashboard') },
    { id: 'logs-show-logs', handler: () => setViewMode('logs') },
  ])

  const loadMoreLogs = useCallback(() => {
    const { isFetching, hasNextPage, fetchNextPage } = logsQueryRef.current
    if (!isFetching && hasNextPage) {
      fetchNextPage()
    }
  }, [])

  const handleNavigateNextEvent = useEffectEvent(handleNavigateNext)
  const handleNavigatePrevEvent = useEffectEvent(handleNavigatePrev)
  const writeExecutionIdEvent = useEffectEvent((value: string | null) => {
    writeExecutionId(value)
  })

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (activeLogTabRef.current === 'trace' || isPurgeOpenRef.current) return
      const currentLogs = logsRef.current
      const currentIndex = selectedLogIndexRef.current
      if (currentLogs.length === 0) return

      if (currentIndex === -1 && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault()
        shouldScrollIntoViewRef.current = true
        dispatch({ type: 'SELECT_LOG', logId: currentLogs[0].id })
        return
      }

      if (e.key === 'ArrowUp' && !e.metaKey && !e.ctrlKey && currentIndex > 0) {
        e.preventDefault()
        handleNavigatePrevEvent()
      }

      if (
        e.key === 'ArrowDown' &&
        !e.metaKey &&
        !e.ctrlKey &&
        currentIndex < currentLogs.length - 1
      ) {
        e.preventDefault()
        handleNavigateNextEvent()
      }

      if (e.key === 'Enter' && selectedLogIdRef.current) {
        e.preventDefault()
        const willOpen = !isSidebarOpenRef.current
        dispatch({ type: 'TOGGLE_SIDEBAR' })
        if (willOpen) {
          const log = currentLogs.find((l) => l.id === selectedLogIdRef.current)
          writeExecutionIdEvent(log?.executionId ?? null)
        } else {
          writeExecutionIdEvent(null)
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  const handleCloseContextMenu = useCallback(() => setContextMenuOpen(false), [])
  function handleClosePreview() {
    setPreviewLogId(null)
  }

  const rows: ResourceRow[] = useMemo(
    () =>
      logs.map((log) => {
        const formattedDate = formatDate(log.createdAt)
        const displayStatus = getDisplayStatus(log.status)
        const workflowName = getLogWorkflowLabel(log)

        const durationMs = parseDuration({ duration: log.duration ?? undefined })
        const durationText =
          durationMs != null ? (formatDuration(durationMs, { precision: 2 }) ?? '—') : '—'

        const costCredits =
          typeof log.cost?.total === 'number' ? dollarsToCredits(log.cost.total) : null
        const costText =
          costCredits !== null
            ? `${costCredits.toLocaleString()} ${costCredits === 1 ? 'credit' : 'credits'}`
            : '—'

        return {
          id: log.id,
          cells: {
            workflow: {
              label: workflowName,
            },
            date: { label: `${formattedDate.compactDate} ${formattedDate.compactTime}` },
            status: { content: <StatusBadge status={displayStatus} /> },
            cost: { label: costText },
            trigger: { content: <TriggerBadge trigger={log.trigger || 'manual'} /> },
            duration: { label: durationText },
          },
        }
      }),
    [logs]
  )

  const visibleRowIds = useMemo(() => rows.map((row) => row.id), [rows])

  const { selectedRowIds, selectable } = useResourceRowSelection({
    visibleRowIds,
    isKeyboardBlocked: () =>
      !canPurge ||
      isDashboardView ||
      effectiveSidebarOpen ||
      contextMenuOpen ||
      isPurgeOpen ||
      previewLogId !== null,
    onDeleteSelected: () => openPurgeForSelection(),
  })
  const menuActsOnSelection = contextMenuLog !== null && selectedRowIds.has(contextMenuLog.id)

  const openPurge = useCallback((targets: WorkflowLogSummary[]) => {
    setPurgeRunIds([...new Set(targets.flatMap((log) => log.executionId ?? []))])
    setIsPurgeOpen(true)
  }, [])

  const openPurgeForSelection = useCallback(
    () => openPurge(logs.filter((log) => selectedRowIds.has(log.id))),
    [logs, selectedRowIds, openPurge]
  )

  const handlePurgeFromMenu = useCallback(() => {
    if (menuActsOnSelection) openPurgeForSelection()
    else if (contextMenuLog) openPurge([contextMenuLog])
  }, [contextMenuLog, menuActsOnSelection, openPurge, openPurgeForSelection])

  async function refreshAfterPurge() {
    if (selectedLog?.executionId && purgeRunIds.includes(selectedLog.executionId)) {
      handleCloseSidebar()
    }
    await refreshActiveView()
  }

  const sidebarOverlay = (
    <LogDetails
      log={selectedLog}
      isOpen={effectiveSidebarOpen}
      onClose={handleCloseSidebar}
      onNavigateNext={handleNavigateNext}
      onNavigatePrev={handleNavigatePrev}
      hasNext={selectedLogIndex >= 0 && selectedLogIndex < logs.length - 1}
      hasPrev={selectedLogIndex > 0}
      onRetryExecution={handleRetrySidebarExecution}
      isRetryPending={retryExecution.isPending}
      onActiveTabChange={handleActiveTabChange}
      isExecutionSnapshotOpen={isExecutionSnapshotOpen}
      onExecutionSnapshotOpenChange={setIsExecutionSnapshotOpen}
    />
  )

  const { data: allWorkflows = {} } = useWorkflowMap(workspaceId)
  const { data: folders = {} } = useFolderMap(workspaceId)

  const filterTags = useMemo<FilterTag[]>(() => {
    const tags: FilterTag[] = []

    if (level && level !== 'all') {
      const statuses = level.split(',').filter(Boolean)
      const labels = statuses.map((s) => STATUS_CONFIG[s as LogStatus]?.label ?? s)
      tags.push({
        label: `Status: ${labels.join(', ')}`,
        onRemove: () => setLevel('all'),
      })
    }

    if (workflowIds.length > 0) {
      const names = workflowIds.map((id) => allWorkflows[id]?.name ?? id.slice(0, 8))
      tags.push({
        label: `Workflow: ${names.join(', ')}`,
        onRemove: () => setWorkflowIds([]),
      })
    }

    if (folderIds.length > 0) {
      const names = folderIds.map((id) => folders[id]?.name ?? id.slice(0, 8))
      tags.push({
        label: `Folder: ${names.join(', ')}`,
        onRemove: () => setFolderIds([]),
      })
    }

    if (triggers.length > 0) {
      tags.push({
        label: `Trigger: ${triggers.join(', ')}`,
        onRemove: () => setTriggers([]),
      })
    }

    if (timeRange !== 'All time') {
      tags.push({
        label:
          timeRange === 'Custom range' && startDate && endDate
            ? `${formatDateShort(startDate)} – ${formatDateShort(endDate)}`
            : timeRange,
        onRemove: () => {
          clearDateRange()
          setTimeRange('All time')
        },
      })
    }

    return tags
  }, [
    level,
    setLevel,
    workflowIds,
    setWorkflowIds,
    allWorkflows,
    folderIds,
    setFolderIds,
    folders,
    triggers,
    setTriggers,
    timeRange,
    startDate,
    endDate,
    clearDateRange,
    setTimeRange,
  ])

  /** Logs has no folder navigation, so the graphic means "nothing has ever run here". */
  const showEmptyState = isResourceListEmpty({
    rowCount: rows.length,
    isLoading: logsQuery.isLoading,
    isPlaceholderData: logsQuery.isPlaceholderData,
    error: logsQuery.error,
    search: debouncedSearchQuery,
    filterCount: filterTags.length,
  })

  const workflowsData = useMemo<WorkflowData[]>(
    () =>
      Object.values(allWorkflows).map((w) => ({
        id: w.id,
        name: w.name,
        description: w.description,
      })),
    [allWorkflows]
  )
  const foldersData = useMemo<FolderData[]>(
    () => Object.values(folders).map((f) => ({ id: f.id, name: f.name })),
    [folders]
  )
  const triggersData = useMemo<TriggerData[]>(
    () => getTriggerOptions().map((t) => ({ value: t.value, label: t.label, color: t.color })),
    []
  )
  const suggestionEngine = useMemo(
    () => new SearchSuggestions(workflowsData, foldersData, triggersData, canViewCost),
    [workflowsData, foldersData, triggersData, canViewCost]
  )

  const handleFiltersChange = useCallback(
    (filters: ParsedFilter[], textSearch: string) => {
      const filterStrings = filters.map(
        (f) => `${f.field}:${f.operator !== '=' ? f.operator : ''}${f.originalValue}`
      )
      const fullQuery = [...filterStrings, textSearch].filter(Boolean).join(' ')
      setUrlSearchQuery(fullQuery)
    },
    [setUrlSearchQuery]
  )

  const getSuggestions = useCallback(
    (input: string) => suggestionEngine.getSuggestions(input),
    [suggestionEngine]
  )

  const {
    appliedFilters,
    currentInput,
    textSearch,
    isOpen: isSuggestionsOpen,
    suggestions,
    sections,
    highlightedIndex,
    highlightedBadgeIndex,
    inputRef: searchInputRef,
    dropdownRef: searchDropdownRef,
    handleInputChange: handleSearchInputChange,
    handleSuggestionSelect,
    handleKeyDown: handleSearchKeyDown,
    handleFocus: handleSearchFocus,
    handleBlur: handleSearchBlur,
    removeBadge,
    clearAll: clearSearch,
    setHighlightedIndex,
    initializeFromQuery,
  } = useSearchState({
    onFiltersChange: handleFiltersChange,
    getSuggestions,
  })

  const lastExternalSearchValue = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (urlSearchQuery === lastExternalSearchValue.current) return
    const isMount = lastExternalSearchValue.current === undefined
    lastExternalSearchValue.current = urlSearchQuery
    // On mount with no initial query, skip the no-op parse
    if (isMount && !urlSearchQuery) return
    const parsed = parseQuery(urlSearchQuery)
    initializeFromQuery(parsed.textSearch, parsed.filters)
  }, [urlSearchQuery, initializeFromQuery])

  useEffect(() => {
    if (!isSuggestionsOpen || highlightedIndex < 0) return
    const container = searchDropdownRef.current
    const el = container?.querySelector(`[data-index="${highlightedIndex}"]`)
    if (container && el) {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [isSuggestionsOpen, highlightedIndex])

  const suggestionsDropdown = useMemo(() => {
    if (!isSuggestionsOpen || suggestions.length === 0) return undefined
    const suggestionType =
      sections.length > 0 ? 'multi-section' : (suggestions[0]?.category ?? null)

    return (
      <div className='max-h-96 overflow-y-auto px-1'>
        {sections.length > 0 ? (
          <div className='py-1'>
            {suggestions[0]?.category === 'show-all' && (
              <SuggestionButton
                suggestion={suggestions[0]}
                index={0}
                highlighted={highlightedIndex === 0}
                onHover={setHighlightedIndex}
                onSelect={handleSuggestionSelect}
              />
            )}
            {sections.map((section) => (
              <div key={section.title}>
                <div className='px-3 py-1.5 text-caption tracking-wide text-[var(--text-tertiary)] uppercase'>
                  {section.title}
                </div>
                {section.suggestions.map((suggestion) => {
                  if (suggestion.category === 'show-all') return null
                  const index = suggestions.indexOf(suggestion)
                  return (
                    <SuggestionButton
                      key={suggestion.id}
                      suggestion={suggestion}
                      index={index}
                      highlighted={index === highlightedIndex}
                      onHover={setHighlightedIndex}
                      onSelect={handleSuggestionSelect}
                      showCategory
                    />
                  )
                })}
              </div>
            ))}
          </div>
        ) : (
          <div className='py-1'>
            {suggestionType === 'filters' && (
              <div className='px-3 py-1.5 text-caption tracking-wide text-[var(--text-tertiary)] uppercase'>
                Suggested filters
              </div>
            )}
            {suggestions.map((suggestion, index) => (
              <SuggestionButton
                key={suggestion.id}
                suggestion={suggestion}
                index={index}
                highlighted={index === highlightedIndex}
                onHover={setHighlightedIndex}
                onSelect={handleSuggestionSelect}
              />
            ))}
          </div>
        )}
      </div>
    )
  }, [
    isSuggestionsOpen,
    suggestions,
    sections,
    highlightedIndex,
    setHighlightedIndex,
    handleSuggestionSelect,
  ])

  const searchTags = useMemo(
    () => [
      ...appliedFilters.map((f, i) => ({
        label: f.field,
        value: `${f.operator !== '=' ? f.operator : ''}${f.originalValue}`,
        onRemove: () => removeBadge(i),
      })),
      ...(textSearch
        ? [
            {
              label: 'search',
              value: textSearch,
              onRemove: () => handleFiltersChange(appliedFilters, ''),
            },
          ]
        : []),
    ],
    [appliedFilters, textSearch, removeBadge, handleFiltersChange]
  )

  const sortConfig = useMemo<SortConfig>(
    () => ({
      options: [
        { id: 'date', label: 'Date' },
        { id: 'duration', label: 'Duration' },
        ...(canViewCost ? [{ id: 'cost', label: 'Cost' }] : []),
        { id: 'status', label: 'Status' },
      ],
      active: activeSort,
      onSort,
      onClear: onClearSort,
    }),
    [activeSort, canViewCost, onSort, onClearSort]
  )

  const searchConfig = useMemo<SearchConfig>(
    () => ({
      value: currentInput,
      onChange: handleSearchInputChange,
      placeholder: 'Search logs...',
      inputRef: searchInputRef,
      onKeyDown: handleSearchKeyDown,
      onFocus: handleSearchFocus,
      onBlur: handleSearchBlur,
      tags: searchTags.length > 0 ? searchTags : undefined,
      highlightedTagIndex: highlightedBadgeIndex,
      onClearAll: clearSearch,
      dropdown: suggestionsDropdown,
      dropdownRef: searchDropdownRef,
    }),
    [
      currentInput,
      handleSearchInputChange,
      searchInputRef,
      handleSearchKeyDown,
      handleSearchFocus,
      handleSearchBlur,
      searchTags,
      highlightedBadgeIndex,
      clearSearch,
      suggestionsDropdown,
      searchDropdownRef,
    ]
  )

  const hasExportableLogs = isDashboardView
    ? !dashboardStatsQuery.isPlaceholderData && (dashboardStatsQuery.data?.totalRuns ?? 0) > 0
    : !logsQuery.isPlaceholderData && logs.length > 0

  const headerActions = useMemo<ResourceAction[]>(
    () => [
      ...(canExport
        ? [
            {
              text: 'Export',
              icon: Download,
              onSelect: handleExport,
              disabled: !userPermissions.canEdit || isExporting || !hasExportableLogs,
            },
          ]
        : []),
      getLogsRefreshAction({
        newLogCount: isDashboardView ? 0 : newLogCount,
        hasUpdates: !isDashboardView && hasSnapshotUpdates,
        isRefreshing: isVisuallyRefreshing,
        onRefresh: handleRefresh,
      }),
      {
        text: 'Logs',
        onSelect: () => setViewMode('logs'),
        active: !isDashboardView,
      },
      {
        text: 'Dashboard',
        onSelect: () => setViewMode('dashboard'),
        active: isDashboardView,
      },
    ],
    [
      isDashboardView,
      setViewMode,
      newLogCount,
      hasSnapshotUpdates,
      isVisuallyRefreshing,
      handleRefresh,
      handleExport,
      canExport,
      userPermissions.canEdit,
      isExporting,
      hasExportableLogs,
    ]
  )

  return (
    <>
      <Resource>
        <Resource.Header icon={Library} title='Logs' actions={headerActions} />
        <Resource.Options
          search={searchConfig}
          sort={sortConfig}
          filter={{
            content: (
              <LogsFilterPanel
                searchQuery={urlSearchQuery}
                onSearchQueryChange={setUrlSearchQuery}
              />
            ),
          }}
          filterTags={filterTags}
        />
        {isDashboardView ? (
          <div className='relative flex min-h-0 flex-1 flex-col overflow-hidden'>
            <div className='flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-6'>
              <Dashboard
                stats={dashboardStatsQuery.data}
                isLoading={dashboardStatsQuery.isLoading}
                error={dashboardStatsQuery.error}
                searchQuery={debouncedSearchQuery}
              />
            </div>
            {sidebarOverlay}
          </div>
        ) : (
          <Resource.Table
            apiRef={resourceTableRef}
            virtualized
            columns={canViewCost ? LOG_COLUMNS : LOG_COLUMNS_WITHOUT_COST}
            rows={rows}
            emptyState={showEmptyState ? <LogsEmptyState /> : undefined}
            selectedRowId={selectedLogId}
            onRowClick={handleLogClick}
            onRowHover={handleLogHover}
            onRowContextMenu={handleLogContextMenu}
            onLoadMore={loadMoreLogs}
            hasMore={logsQuery.hasNextPage ?? false}
            isLoadingMore={logsQuery.isFetchingNextPage}
            selectable={canPurge ? selectable : undefined}
            overlay={
              <>
                {sidebarOverlay}
                {canPurge && (
                  <ResourceActionBar
                    selectedCount={selectedRowIds.size}
                    onDelete={openPurgeForSelection}
                    deleteLabel='Purge'
                  />
                )}
              </>
            }
          />
        )}
      </Resource>

      <LogRowContextMenu
        isOpen={contextMenuOpen}
        position={contextMenuPosition}
        onClose={handleCloseContextMenu}
        log={contextMenuLog}
        onCopyExecutionId={handleCopyExecutionId}
        onCopyLink={handleCopyLink}
        onOpenWorkflow={handleOpenWorkflow}
        onOpenPreview={handleOpenPreview}
        onCancelExecution={handleCancelExecution}
        onRetryExecution={handleRetryExecution}
        canCancelExecution={userPermissions.canEdit}
        isCancelPending={cancelExecution.isPending}
        cancelPendingExecutionId={cancelExecution.variables?.executionId}
        isRetryPending={retryExecution.isPending}
        onToggleWorkflowFilter={handleToggleWorkflowFilter}
        onClearAllFilters={handleClearAllFilters}
        isFilteredByThisWorkflow={isFilteredByThisWorkflow}
        hasActiveFilters={filtersActive}
        onPurge={canPurge ? handlePurgeFromMenu : undefined}
        purgeCount={menuActsOnSelection ? selectedRowIds.size : 1}
      />

      <PurgeLogsModal
        open={isPurgeOpen}
        onOpenChange={setIsPurgeOpen}
        workspaceId={workspaceId}
        runIds={purgeRunIds}
        refreshLogs={refreshAfterPurge}
      />

      {previewLogId !== null && (
        <RunPreview logId={previewLogId} workspaceId={workspaceId} onClose={handleClosePreview} />
      )}
    </>
  )
}

interface LogsFilterPanelProps {
  searchQuery: string
  onSearchQueryChange: (query: string) => void
}

function LogsFilterPanel({ searchQuery, onSearchQueryChange }: LogsFilterPanelProps) {
  const params = useParams()
  const workspaceId = params.workspaceId as string

  const {
    level,
    setLevel,
    workflowIds,
    setWorkflowIds,
    folderIds,
    setFolderIds,
    triggers,
    setTriggers,
    timeRange,
    setTimeRange,
    startDate,
    endDate,
    setDateRange,
    clearDateRange,
    resetFilters,
  } = useLogFilters()

  const [datePickerOpen, setDatePickerOpen] = useState(false)
  const previousTimeRangeRef = useRef(timeRange)
  const dateRangeAppliedRef = useRef(false)
  const { data: folders = {} } = useFolderMap(workspaceId)
  const { data: allWorkflowList = [] } = useWorkflows(workspaceId)

  const workflows = allWorkflowList.map((w) => ({ id: w.id, name: w.name }))
  const folderList = Object.values(folders).filter((f) => f.workspaceId === workspaceId)

  const selectedStatuses = level === 'all' || !level ? [] : level.split(',').filter(Boolean)

  const statusOptions: ComboboxOption[] = useMemo(
    () =>
      (Object.keys(STATUS_CONFIG) as LogStatus[])
        .filter((status) => STATUS_CONFIG[status].filterable)
        .map((status) => ({
          value: status,
          label: STATUS_CONFIG[status].label,
          icon: getColorIcon(STATUS_CONFIG[status].color),
        })),
    []
  )

  const handleStatusChange = (values: string[]) => {
    setLevel(values.length === 0 ? 'all' : values.join(','))
  }

  const statusDisplayLabel =
    selectedStatuses.length === 0
      ? 'Status'
      : selectedStatuses.length === 1
        ? statusOptions.find((s) => s.value === selectedStatuses[0])?.label || '1 selected'
        : `${selectedStatuses.length} selected`

  const selectedStatusColor =
    selectedStatuses.length === 1
      ? (STATUS_CONFIG[selectedStatuses[0] as LogStatus]?.color ?? null)
      : null

  const workflowOptions: ComboboxOption[] = workflows.map((w) => ({
    value: w.id,
    label: w.name,
    icon: WorkflowOptionIcon,
  }))

  const workflowDisplayLabel =
    workflowIds.length === 0
      ? 'Workflow'
      : workflowIds.length === 1
        ? workflows.find((w) => w.id === workflowIds[0])?.name || '1 selected'
        : `${workflowIds.length} workflows`

  const selectedWorkflow =
    workflowIds.length === 1 ? workflows.find((w) => w.id === workflowIds[0]) : null

  const folderOptions: ComboboxOption[] = folderList.map((f) => ({ value: f.id, label: f.name }))

  const folderDisplayLabel =
    folderIds.length === 0
      ? 'Folder'
      : folderIds.length === 1
        ? folderList.find((f) => f.id === folderIds[0])?.name || '1 selected'
        : `${folderIds.length} folders`

  const triggerOptions: ComboboxOption[] = useMemo(
    () =>
      getTriggerOptions().map((t) => ({
        value: t.value,
        label: t.label,
        icon: getTriggerIcon(t.value),
      })),
    []
  )

  const triggerDisplayLabel =
    triggers.length === 0
      ? 'Trigger'
      : triggers.length === 1
        ? triggerOptions.find((t) => t.value === triggers[0])?.label || '1 selected'
        : `${triggers.length} triggers`

  const timeDisplayLabel =
    timeRange === 'All time'
      ? 'Time'
      : timeRange === 'Custom range' && startDate && endDate
        ? `${formatDateShort(startDate)} - ${formatDateShort(endDate)}`
        : timeRange === 'Custom range'
          ? 'Custom range'
          : timeRange

  const handleTimeRangeChange = (val: string) => {
    if (val === 'Custom range') {
      previousTimeRangeRef.current = timeRange
      setDatePickerOpen(true)
    } else {
      clearDateRange()
      setTimeRange(val as typeof timeRange)
    }
  }

  const handleDateRangeApply = (start: string, end: string) => {
    dateRangeAppliedRef.current = true
    setDateRange(start, end)
    setDatePickerOpen(false)
  }

  const handleDatePickerCancel = () => {
    if (timeRange === 'Custom range' && !startDate) {
      setTimeRange(previousTimeRangeRef.current)
    }
    setDatePickerOpen(false)
  }

  const filtersActive = hasActiveFilters({
    timeRange,
    level,
    workflowIds,
    folderIds,
    triggers,
    searchQuery,
  })

  const handleClearFilters = () => {
    resetFilters()
    onSearchQueryChange('')
  }

  return (
    <div className='flex w-[240px] flex-col gap-4 p-3'>
      <div className='flex flex-col gap-[9px]'>
        <span className='text-small text-[var(--text-muted)]'>Status</span>
        <ChipCombobox
          options={statusOptions}
          multiSelect
          multiSelectValues={selectedStatuses}
          onMultiSelectChange={handleStatusChange}
          placeholder='All statuses'
          overlayLabel={statusDisplayLabel}
          overlayContent={
            <span className='flex w-full min-w-0 items-center gap-1.5 text-[var(--text-primary)]'>
              {selectedStatusColor && (
                <div
                  className='shrink-0 rounded-[3px]'
                  style={{ backgroundColor: selectedStatusColor, width: 8, height: 8 }}
                />
              )}
              <span className='min-w-0 flex-1'>{statusDisplayLabel}</span>
            </span>
          }
          showAllOption
          allOptionLabel='All statuses'
          className='w-full'
        />
      </div>

      <div className='flex flex-col gap-[9px]'>
        <span className='text-small text-[var(--text-muted)]'>Workflow</span>
        <ChipCombobox
          options={workflowOptions}
          multiSelect
          multiSelectValues={workflowIds}
          onMultiSelectChange={setWorkflowIds}
          placeholder='All workflows'
          overlayLabel={workflowDisplayLabel}
          overlayContent={
            <span className='flex w-full min-w-0 items-center gap-1.5 text-[var(--text-primary)]'>
              {selectedWorkflow && (
                <Workflow className='size-[14px] shrink-0 text-[var(--text-icon)]' />
              )}
              <span className='min-w-0 flex-1'>{workflowDisplayLabel}</span>
            </span>
          }
          searchable
          searchPlaceholder='Search workflows...'
          showAllOption
          allOptionLabel='All workflows'
          className='w-full'
        />
      </div>

      <div className='flex flex-col gap-[9px]'>
        <span className='text-small text-[var(--text-muted)]'>Folder</span>
        <ChipCombobox
          options={folderOptions}
          multiSelect
          multiSelectValues={folderIds}
          onMultiSelectChange={setFolderIds}
          placeholder='All folders'
          overlayLabel={folderDisplayLabel}
          overlayContent={folderDisplayLabel}
          searchable
          searchPlaceholder='Search folders...'
          showAllOption
          allOptionLabel='All folders'
          className='w-full'
        />
      </div>

      <div className='flex flex-col gap-[9px]'>
        <span className='text-small text-[var(--text-muted)]'>Trigger</span>
        <ChipCombobox
          options={triggerOptions}
          multiSelect
          multiSelectValues={triggers}
          onMultiSelectChange={setTriggers}
          placeholder='All triggers'
          overlayLabel={triggerDisplayLabel}
          overlayContent={triggerDisplayLabel}
          searchable
          searchPlaceholder='Search triggers...'
          showAllOption
          allOptionLabel='All triggers'
          className='w-full'
        />
      </div>

      <div className='flex flex-col gap-[9px]'>
        <span className='text-small text-[var(--text-muted)]'>Time range</span>
        <div className='relative'>
          <ChipCombobox
            options={TIME_RANGE_OPTIONS}
            value={timeRange}
            onChange={handleTimeRangeChange}
            placeholder='All time'
            overlayLabel={timeDisplayLabel}
            overlayContent={timeDisplayLabel}
            className='w-full'
            maxHeight={320}
          />
          <Popover
            open={datePickerOpen}
            onOpenChange={(isOpen) => {
              if (!isOpen) {
                if (dateRangeAppliedRef.current) {
                  dateRangeAppliedRef.current = false
                } else {
                  handleDatePickerCancel()
                }
              }
            }}
          >
            <PopoverAnchor className='pointer-events-none absolute inset-0' />
            <PopoverContent align='start' sideOffset={4} className='w-auto p-0'>
              <Calendar
                mode='range'
                showTime
                startDate={startDate}
                endDate={endDate}
                onRangeChange={handleDateRangeApply}
                onCancel={handleDatePickerCancel}
              />
            </PopoverContent>
          </Popover>
        </div>
      </div>

      {filtersActive && (
        <Button
          variant='active'
          onClick={handleClearFilters}
          className='h-[32px] w-full rounded-md'
        >
          Clear all filters
        </Button>
      )}
    </div>
  )
}

function SuggestionButton({
  suggestion,
  index,
  highlighted,
  onHover,
  onSelect,
  showCategory,
}: {
  suggestion: Suggestion
  index: number
  highlighted: boolean
  onHover: (i: number) => void
  onSelect: (s: Suggestion) => void
  showCategory?: boolean
}) {
  return (
    <Button
      type='button'
      variant='ghost'
      data-index={index}
      className={cn(
        'h-auto w-full justify-start rounded-md px-3 py-2 text-left transition-colors hover-hover:bg-[var(--surface-5)]',
        highlighted && 'bg-[var(--surface-5)]'
      )}
      onMouseEnter={() => onHover(index)}
      onMouseDown={(e) => {
        e.preventDefault()
        onSelect(suggestion)
      }}
    >
      <div className='flex w-full items-center justify-between gap-3'>
        <OverflowText label={suggestion.label} className='flex-1 text-small' />
        {showCategory && suggestion.value !== suggestion.label && (
          <div className='shrink-0 font-mono text-xs text-[var(--text-muted)]'>
            {suggestion.category === 'workflow' || suggestion.category === 'folder'
              ? `${suggestion.category}:`
              : ''}
          </div>
        )}
        {!showCategory && suggestion.description && (
          <div className='shrink-0 text-xs text-[var(--text-muted)]'>{suggestion.value}</div>
        )}
      </div>
    </Button>
  )
}
