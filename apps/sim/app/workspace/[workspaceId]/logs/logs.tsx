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
  Calendar,
  Chip,
  ChipCombobox,
  ChipDropdown,
  ChipTabs,
  cn,
  type ComboboxOption,
  Library,
  MENU_STYLES,
  OverflowText,
  Popover,
  PopoverAnchor,
  PopoverContent,
  toast,
  useCopyToClipboard,
} from '@sim/emcn'
import { Workflow } from '@sim/emcn/icons'
import { formatCount, formatDuration } from '@sim/utils/formatting'
import { useQueryClient } from '@tanstack/react-query'
import { useParams, useRouter } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { ResourceLoadError, ResourceNoResults } from '@/components/resource-states'
import { SettingsActionChip } from '@/components/settings/settings-header'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { WorkflowLogRow, WorkflowLogSummary } from '@/lib/api/contracts/logs'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'
import { getContextMenuPosition } from '@/lib/core/utils/context-menu'
import { formatDateShort, formatDayTime } from '@/lib/core/utils/date-display'
import { hasActiveFilters } from '@/lib/logs/filters'
import { getTriggerOptions } from '@/lib/logs/get-trigger-options'
import { type ParsedFilter, parseQuery } from '@/lib/logs/query-parser'
import {
  type FolderData,
  SearchSuggestions,
  type TriggerData,
  type WorkflowData,
} from '@/lib/logs/search-suggestions'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import type {
  FilterTag,
  SearchConfig,
  SortConfig,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import type { ResourceRow } from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  Resource,
  type ResourceTableHandle,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import { resourceListState } from '@/app/workspace/[workspaceId]/components/resource/resource-list-state'
import { getLogsRefreshAction } from '@/app/workspace/[workspaceId]/logs/components/log-refresh-action'
import { LOG_COLUMNS, LOGS_VIEWS } from '@/app/workspace/[workspaceId]/logs/constants'
import { useLogFilters } from '@/app/workspace/[workspaceId]/logs/hooks/use-log-filters'
import { useSearchState } from '@/app/workspace/[workspaceId]/logs/hooks/use-search-state'
import {
  executionIdParam,
  executionIdWriteOptions,
  logDetailsTabParam,
  logDetailsTabUrlKeys,
  logFilterUrlKeys,
  logSortParams,
  logsViewParam,
} from '@/app/workspace/[workspaceId]/logs/search-params'
import type { Suggestion } from '@/app/workspace/[workspaceId]/logs/types'
import { useRegisterGlobalCommands } from '@/app/workspace/[workspaceId]/providers/global-commands-provider'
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
import { CORE_TRIGGER_TYPES } from '@/stores/logs/filters/types'
import { Dashboard, LogDetails, LogRowContextMenu } from './components'
import {
  getDisplayStatus,
  getLogWorkflowLabel,
  type LogStatus,
  parseDuration,
  resolveLogWorkflowId,
  RunStatusText,
  STATUS_CONFIG,
  TriggerLabel,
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

/** Focus inside these keeps Arrow keys and Enter from moving or opening the selected log. */
const LIST_KEYS_OWNER_SELECTOR =
  '[role="menu"],[role="listbox"],[role="dialog"],[role="alertdialog"]'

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
      className={cn(className, 'size-2 shrink-0 rounded-xs')}
      style={{ backgroundColor: color }}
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
  const router = useRouter()
  const { copy: copyToClipboard } = useCopyToClipboard()
  const workspaceId = params.workspaceId as string

  const {
    timeRange,
    startDate,
    endDate,
    level,
    workflowIds,
    folderIds,
    searchQuery: urlSearchQuery,
    setSearchQuery: setUrlSearchQuery,
    triggers,
    resetFilters,
    setFolderIds,
    setTriggers,
  } = useLogFilters()

  const [viewMode, setViewMode] = useQueryState(logsViewParam.key, {
    ...logsViewParam.parser,
    ...logFilterUrlKeys,
  })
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

  const logsRef = useRef<WorkflowLogSummary[]>([])
  const selectedLogIndexRef = useRef(-1)
  const selectedLogIdRef = useRef<string | null>(null)
  const isSidebarOpenRef = useRef(false)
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
  const canViewCost = isCapabilityAllowed('logs.cost')

  const [contextMenuOpen, setContextMenuOpen] = useState(false)
  const [contextMenuPosition, setContextMenuPosition] = useState({ x: 0, y: 0 })
  const [contextMenuLog, setContextMenuLog] = useState<WorkflowLogSummary | null>(null)

  const queryClient = useQueryClient()

  const selectedDetailQuery = useLogPanelDetail(selectedLogId ?? undefined, workspaceId, {
    enabled: isSidebarOpen && (!isStepping || settledLogId === selectedLogId),
    showsTraceContent: isCapabilityAllowed('logs.trace_spans') && logDetailsTab === 'trace',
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
  const logsBlocked = isBlockingQueryError(logsQuery)
  const logsData = logsBlocked ? undefined : logsQuery.data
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
  const { refetch: refetchDashboardStats } = dashboardStatsQuery
  const retryDashboardStats = useCallback(() => {
    void refetchDashboardStats()
  }, [refetchDashboardStats])

  const logs = useMemo(() => {
    return logsData?.pages?.flatMap((page) => page.logs) ?? []
  }, [logsData?.pages])

  const selectedLogIndex = selectedLogId ? logs.findIndex((l) => l.id === selectedLogId) : -1
  const selectedLogFromList = selectedLogIndex >= 0 ? logs[selectedLogIndex] : null
  const selectedDetail = isBlockingQueryError(selectedDetailQuery)
    ? undefined
    : selectedDetailQuery.data
  const selectedLog = selectedDetail ?? selectedLogFromList ?? null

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
   * Strip the `tab` param whenever the detail panel transitions from open to closed — by the X button, toggling the same row, or the keyboard — so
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

  const handleCopyLink = useCallback(() => {
    if (!contextMenuLog?.executionId) return
    const url = `${window.location.origin}/workspace/${workspaceId}/logs?executionId=${contextMenuLog.executionId}`
    void copyToClipboard(url).then((copied) => {
      if (copied) toast.success('Link copied')
      else toast.error("Couldn't copy link")
    })
  }, [contextMenuLog, workspaceId, copyToClipboard])

  const handleOpenWorkflow = useCallback(() => {
    const wfId = contextMenuLog ? resolveLogWorkflowId(contextMenuLog) : null
    if (wfId) router.push(workflowEditorPath(workspaceId, wfId))
  }, [contextMenuLog, workspaceId, router])

  /**
   * `resetFilters()` already clears `search` (sets it to null), so no separate
   * search reset is needed here.
   */
  const handleClearAllFilters = useCallback(() => {
    resetFilters()
  }, [resetFilters])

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
      toast.error("Couldn't stop run", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }, [contextMenuLog, userPermissions.canEdit])

  const retryLog = useCallback(
    async (log: WorkflowLogRow | null) => {
      const workflowId = log?.workflow?.id || log?.workflowId
      const executionId = log?.executionId
      if (!userPermissions.canEdit || !workflowId || !executionId) return

      try {
        await retryExecution.mutateAsync({ workflowId, executionId })
        toast.success('Run started')
      } catch (error) {
        toast.error("Couldn't start run", {
          description: getUserFacingErrorMessage(error, ''),
        })
      }
    },
    [userPermissions.canEdit]
  )

  const handleRetryExecution = useCallback(() => {
    retryLog(contextMenuLog)
  }, [contextMenuLog, retryLog])

  const handleRetrySidebarExecution = useCallback(() => {
    retryLog(selectedLog)
  }, [selectedLog, retryLog])

  useEffect(() => {
    if (!selectedLogId || !shouldScrollIntoViewRef.current) return
    shouldScrollIntoViewRef.current = false
    // Route through the virtualizer; a querySelector would miss windowed-out rows.
    resourceTableRef.current?.scrollToRow(selectedLogId)
  }, [selectedLogId, selectedLogIndex])

  const effectiveSidebarOpen = isSidebarOpen && (selectedLogIndex !== -1 || !!selectedDetail)

  /**
   * Only a refresh the person started spins the chip. First loads and background refetches
   * (polling, focus) stay quiet, or the chip would flash in and out on every poll.
   */
  const [isRefreshing, setIsRefreshing] = useState(false)

  const handleRefresh = useCallback(async () => {
    if (selectedLogIdRef.current && isSidebarOpenRef.current) {
      activeLogRefetchRef.current()
    }
    setIsRefreshing(true)
    try {
      await activeViewRefetchRef.current()
    } catch (error) {
      toast.error("Couldn't refresh logs", {
        description: getUserFacingErrorMessage(error, ''),
      })
    } finally {
      setIsRefreshing(false)
    }
  }, [])

  useRegisterGlobalCommands(() => [
    { id: 'logs-refresh', handler: () => handleRefresh() },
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
      // An open menu, listbox or dialog owns its arrows and Enter (Radix handles them first).
      if (e.defaultPrevented) return
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest(LIST_KEYS_OWNER_SELECTOR)) return
      const tag = target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (activeLogTabRef.current === 'trace') return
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

  const rows: ResourceRow[] = useMemo(
    () =>
      logs.map((log) => {
        const displayStatus = getDisplayStatus(log.status)
        const workflowName = getLogWorkflowLabel(log)

        const durationMs = parseDuration({ duration: log.duration ?? undefined })
        const durationText =
          durationMs != null ? (formatDuration(durationMs, { precision: 2 }) ?? '—') : '—'

        const costCredits =
          typeof log.cost?.total === 'number' ? dollarsToCredits(log.cost.total) : null
        const costText =
          costCredits !== null
            ? `${formatCount(costCredits)} ${costCredits === 1 ? 'credit' : 'credits'}`
            : '—'

        return {
          id: log.id,
          cells: {
            workflow: {
              label: workflowName,
            },
            date: { label: formatDayTime(log.createdAt) },
            status: { content: <RunStatusText status={displayStatus} /> },
            cost: { label: costText },
            trigger: { content: <TriggerLabel trigger={log.trigger || 'manual'} /> },
            duration: { label: durationText },
          },
        }
      }),
    [logs]
  )

  const sidebarOverlay = (
    <>
      {effectiveSidebarOpen && selectedDetailQuery.error && (
        <ResourceLoadError
          message={getUserFacingErrorMessage(selectedDetailQuery.error, "Couldn't load the log")}
          isRetrying={selectedDetailQuery.isFetching}
          onRetry={() => void selectedDetailQuery.refetch()}
        />
      )}
      <LogDetails
        log={selectedLog}
        isOpen={effectiveSidebarOpen}
        onClose={handleCloseSidebar}
        onNavigateNext={handleNavigateNext}
        onNavigatePrev={handleNavigatePrev}
        hasNext={selectedLogIndex >= 0 && selectedLogIndex < logs.length - 1}
        hasPrev={selectedLogIndex > 0}
        onRetryExecution={userPermissions.hasEditRole ? handleRetrySidebarExecution : undefined}
        isRetryPending={retryExecution.isPending}
        editPausedReason={userPermissions.editPausedReason}
        onActiveTabChange={handleActiveTabChange}
      />
    </>
  )

  const { data: allWorkflows = {} } = useWorkflowMap(workspaceId)
  const { data: folders = {} } = useFolderMap(workspaceId)

  /**
   * Chips for the filters the Filter panel owns. Time range, workflow and status read on their
   * own dropdowns, so they need none, but they still count as narrowing the list.
   */
  const panelFilterTags = useMemo(() => {
    const tags: FilterTag[] = []
    if (folderIds.length > 0) {
      const names = folderIds.map((id) => folders[id]?.name ?? id.slice(0, 8))
      tags.push({ label: `Folder: ${names.join(', ')}`, onRemove: () => setFolderIds([]) })
    }
    if (triggers.length > 0) {
      tags.push({ label: `Trigger: ${triggers.join(', ')}`, onRemove: () => setTriggers([]) })
    }
    return tags
  }, [folderIds, setFolderIds, folders, triggers, setTriggers])

  const filterCount =
    panelFilterTags.length +
    Number(Boolean(level && level !== 'all')) +
    Number(workflowIds.length > 0) +
    Number(timeRange !== 'All time')

  /** Logs has no folder navigation, so the empty line means "nothing has ever run here". */
  const listState = resourceListState({
    rowCount: rows.length,
    isLoading: logsQuery.isLoading,
    isPlaceholderData: logsQuery.isPlaceholderData,
    error: logsQuery.error,
    search: debouncedSearchQuery,
    filterCount,
  })

  const logsLoadError = logsQuery.error && (logsBlocked || !logsQuery.isFetchNextPageError) && (
    <ResourceLoadError
      message={getUserFacingErrorMessage(logsQuery.error, "Couldn't load logs")}
      isRetrying={logsQuery.isFetching}
      onRetry={() => void logsQuery.refetch()}
    />
  )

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
      <div className={cn('max-h-96 overflow-y-auto', MENU_STYLES.padding)}>
        {sections.length > 0 ? (
          <div>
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
                <div className={MENU_STYLES.heading}>{section.title}</div>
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
          <div>
            {suggestionType === 'filters' && (
              <div className={MENU_STYLES.heading}>Suggested filters</div>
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
        { id: 'date', label: 'Started' },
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
      placeholder: 'Search logs…',
      fixedWidth: true,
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

  const refreshAction = getLogsRefreshAction({
    newLogCount: isDashboardView ? 0 : newLogCount,
    hasUpdates: !isDashboardView && hasSnapshotUpdates,
    isRefreshing,
    onRefresh: handleRefresh,
  })

  return (
    <>
      <Resource>
        <Resource.Header
          icon={Library}
          title='Logs'
          tabs={
            <ChipTabs
              aria-label='Logs view'
              value={viewMode}
              options={LOGS_VIEWS}
              onChange={setViewMode}
            />
          }
        />
        <Resource.Options
          search={searchConfig}
          aside={<LogsScopeControls />}
          trailing={refreshAction && <SettingsActionChip action={refreshAction} />}
          sort={sortConfig}
          filter={{
            content: (
              <LogsFilterPanel
                searchQuery={urlSearchQuery}
                onSearchQueryChange={setUrlSearchQuery}
              />
            ),
          }}
          filterTags={panelFilterTags}
        />
        {isDashboardView ? (
          <div className='relative flex min-h-0 flex-1 flex-col overflow-hidden'>
            <div className='flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-4 md:px-page-inline'>
              <Dashboard
                stats={dashboardStatsQuery.data}
                isLoading={dashboardStatsQuery.isLoading}
                error={dashboardStatsQuery.error}
                onRetry={retryDashboardStats}
                isRetrying={dashboardStatsQuery.isFetching}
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
            emptyState={
              !logsData ? (
                logsLoadError || undefined
              ) : listState === 'empty' ? (
                'No logs yet'
              ) : listState === 'no-results' ? (
                <ResourceNoResults
                  noun='logs'
                  search={debouncedSearchQuery}
                  filterCount={filterCount}
                  onClear={handleClearAllFilters}
                />
              ) : undefined
            }
            selectedRowId={selectedLogId}
            onRowClick={handleLogClick}
            onRowHover={handleLogHover}
            onRowContextMenu={handleLogContextMenu}
            onLoadMore={loadMoreLogs}
            hasMore={Boolean(logsData) && (logsQuery.hasNextPage ?? false)}
            isLoadingMore={logsQuery.isFetchingNextPage}
            loadMoreFailed={logsQuery.isFetchNextPageError}
            overlay={sidebarOverlay}
          />
        )}
        {!isDashboardView && logsData && logsLoadError}
      </Resource>

      <LogRowContextMenu
        isOpen={contextMenuOpen}
        position={contextMenuPosition}
        onClose={handleCloseContextMenu}
        log={contextMenuLog}
        onCopyLink={handleCopyLink}
        onOpenWorkflow={handleOpenWorkflow}
        onCancelExecution={handleCancelExecution}
        onRetryExecution={handleRetryExecution}
        canEdit={userPermissions.hasEditRole}
        editPausedReason={userPermissions.editPausedReason}
        isCancelPending={cancelExecution.isPending}
        cancelPendingExecutionId={cancelExecution.variables?.executionId}
        isRetryPending={retryExecution.isPending}
      />
    </>
  )
}

/**
 * The run scope in the control bar, beside the search: time range, workflow and
 * status, each a labelled dropdown that names what it is set to.
 */
function LogsScopeControls() {
  const params = useParams()
  const workspaceId = params.workspaceId as string

  const {
    level,
    setLevel,
    workflowIds,
    setWorkflowIds,
    timeRange,
    setTimeRange,
    startDate,
    endDate,
    setDateRange,
    clearDateRange,
  } = useLogFilters()

  const [datePickerOpen, setDatePickerOpen] = useState(false)
  const previousTimeRangeRef = useRef(timeRange)
  const dateRangeAppliedRef = useRef(false)
  const { data: allWorkflowList = [] } = useWorkflows(workspaceId)

  const selectedStatuses = level === 'all' || !level ? [] : level.split(',').filter(Boolean)

  const workflowOptions = allWorkflowList.map((w) => ({
    value: w.id,
    label: w.name,
    icon: WorkflowOptionIcon,
  }))

  const timeDisplayLabel =
    timeRange === 'Custom range' && startDate && endDate
      ? `${formatDateShort(startDate)} – ${formatDateShort(endDate)}`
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

  return (
    <>
      <div className='relative'>
        <ChipDropdown
          variant='ghost'
          aria-label='Time range'
          options={TIME_RANGE_OPTIONS}
          value={timeRange}
          displayLabel={timeDisplayLabel}
          onChange={handleTimeRangeChange}
          matchTriggerWidth={false}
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
          <PopoverContent
            align='start'
            sideOffset={4}
            className='w-auto p-0'
            onFocusOutside={(event) => event.preventDefault()}
          >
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
      <ChipDropdown
        variant='ghost'
        multiple
        searchable
        searchPlaceholder='Search workflows…'
        aria-label='Workflow'
        allLabel='All workflows'
        options={workflowOptions}
        value={workflowIds}
        onChange={setWorkflowIds}
        matchTriggerWidth={false}
      />
      <ChipDropdown
        variant='ghost'
        multiple
        aria-label='Status'
        allLabel='All statuses'
        options={STATUS_FILTER_OPTIONS}
        value={selectedStatuses}
        onChange={(values) => setLevel(values.length === 0 ? 'all' : values.join(','))}
        matchTriggerWidth={false}
      />
    </>
  )
}

const STATUS_FILTER_OPTIONS = (Object.keys(STATUS_CONFIG) as LogStatus[])
  .filter((status) => STATUS_CONFIG[status].filterable)
  .map((status) => ({
    value: status,
    label: STATUS_CONFIG[status].label,
    // A muted dot would look the same for every muted status, so those carry no dot.
    icon:
      STATUS_CONFIG[status].color === 'var(--text-muted)'
        ? undefined
        : getColorIcon(STATUS_CONFIG[status].color),
  }))

interface LogsFilterPanelProps {
  searchQuery: string
  onSearchQueryChange: (query: string) => void
}

/** The narrower filters behind the Filter button (folder, trigger) and the one clear. */
function LogsFilterPanel({ searchQuery, onSearchQueryChange }: LogsFilterPanelProps) {
  const params = useParams()
  const workspaceId = params.workspaceId as string

  const {
    level,
    workflowIds,
    folderIds,
    setFolderIds,
    triggers,
    setTriggers,
    timeRange,
    resetFilters,
  } = useLogFilters()

  const { data: folders = {} } = useFolderMap(workspaceId)
  const folderList = Object.values(folders).filter((f) => f.workspaceId === workspaceId)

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
      <div className='flex flex-col gap-2'>
        <span className='text-sm text-[var(--text-muted)]'>Folder</span>
        <ChipCombobox
          options={folderOptions}
          multiSelect
          multiSelectValues={folderIds}
          onMultiSelectChange={setFolderIds}
          placeholder='All folders'
          overlayLabel={folderDisplayLabel}
          overlayContent={folderDisplayLabel}
          searchable
          searchPlaceholder='Search folders…'
          showAllOption
          allOptionLabel='All folders'
          className='w-full'
        />
      </div>

      <div className='flex flex-col gap-2'>
        <span className='text-sm text-[var(--text-muted)]'>Trigger</span>
        <ChipCombobox
          options={triggerOptions}
          multiSelect
          multiSelectValues={triggers}
          onMultiSelectChange={setTriggers}
          placeholder='All triggers'
          overlayLabel={triggerDisplayLabel}
          overlayContent={triggerDisplayLabel}
          searchable
          searchPlaceholder='Search triggers…'
          showAllOption
          allOptionLabel='All triggers'
          className='w-full'
        />
      </div>

      {filtersActive && (
        <Chip fullWidth className='justify-center' onClick={handleClearFilters}>
          Clear filters
        </Chip>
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
    <button
      type='button'
      data-index={index}
      className={cn(
        MENU_STYLES.rowLayout,
        MENU_STYLES.sizes.md.className,
        'w-full justify-between text-left text-[var(--text-primary)] outline-none',
        highlighted &&
          'bg-[var(--surface-hover)] forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight] forced-colors:outline-solid'
      )}
      onMouseEnter={() => onHover(index)}
      onMouseDown={(e) => {
        e.preventDefault()
        onSelect(suggestion)
      }}
    >
      <OverflowText label={suggestion.label} className='flex-1' />
      {showCategory && suggestion.value !== suggestion.label && (
        <div className='shrink-0 font-mono text-caption text-[var(--text-muted)]'>
          {suggestion.category === 'workflow' || suggestion.category === 'folder'
            ? `${suggestion.category}:`
            : ''}
        </div>
      )}
      {!showCategory && suggestion.description && (
        <div className='shrink-0 text-caption text-[var(--text-muted)]'>{suggestion.value}</div>
      )}
    </button>
  )
}
