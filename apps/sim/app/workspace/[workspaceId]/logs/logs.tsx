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
  Chip,
  ChipDropdown,
  type ChipDropdownOption,
  cn,
  type ComboboxOption,
  toast,
} from '@sim/emcn'
import { Workflow } from '@sim/emcn/icons'
import { formatDuration } from '@sim/utils/formatting'
import { useQueryClient } from '@tanstack/react-query'
import { useParams } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { QueryLoadError, ResourceNoResults } from '@/components/resource-states'
import { SettingsActionChip } from '@/components/settings/settings-header'
import { toastError } from '@/lib/api/client/error-toast'
import { isBlockingQueryError, readableData } from '@/lib/api/client/errors'
import type { WorkflowLogRow, WorkflowLogSummary } from '@/lib/api/contracts/logs'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'
import { countLabel } from '@/lib/core/utils/count-label'
import { hasActiveFilters } from '@/lib/logs/filters'
import { getTriggerOptions } from '@/lib/logs/get-trigger-options'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { DELETED_WORKFLOW_LABEL } from '@/lib/workflows/labels'
import { DateRangeFilter } from '@/app/workspace/[workspaceId]/components/date-range-filter'
import {
  type FilterTag,
  ResourceFilterPanel,
  ResourceFilterSection,
  type SearchConfig,
  type SortConfig,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import { STATUS_TONE_COLOR } from '@/app/workspace/[workspaceId]/components/resource/components/status-text'
import { timeCell } from '@/app/workspace/[workspaceId]/components/resource/components/time-cell'
import type { ResourceRow } from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  Resource,
  type ResourceTableHandle,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import { resourceListState } from '@/app/workspace/[workspaceId]/components/resource/resource-list-state'
import { copyWithToast } from '@/app/workspace/[workspaceId]/components/row-actions'
import { getLogsRefreshAction } from '@/app/workspace/[workspaceId]/logs/components/log-refresh-action'
import { useFixRunInChat } from '@/app/workspace/[workspaceId]/logs/hooks/use-fix-run-in-chat'
import { useLogFilters } from '@/app/workspace/[workspaceId]/logs/hooks/use-log-filters'
import {
  LOG_COLUMNS,
  LOGS_SEARCH_PLACEHOLDER,
} from '@/app/workspace/[workspaceId]/logs/log-columns'
import {
  executionIdParam,
  executionIdWriteOptions,
  isTimeRange,
  logDetailsTabParam,
  logDetailsTabUrlKeys,
  logFilterUrlKeys,
  logSortParams,
  TIME_RANGES,
} from '@/app/workspace/[workspaceId]/logs/search-params'
import { useRegisterGlobalCommands } from '@/app/workspace/[workspaceId]/providers/global-commands-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import { useFolderMap } from '@/hooks/queries/folders'
import {
  prefetchLogDetail,
  useCancelExecution,
  useLogByExecutionId,
  useLogPanelDetail,
  useLogSnapshotUpdates,
  useLogsSnapshot,
  useNewLogCount,
  useRetryExecution,
} from '@/hooks/queries/logs'
import { useWorkflows } from '@/hooks/queries/workflows'
import { useContextMenu } from '@/hooks/use-context-menu'
import { useDebounce } from '@/hooks/use-debounce'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'
import { useUrlSort } from '@/hooks/use-url-sort'
import { LogDetails, LogRowContextMenu } from './components'
import {
  getDisplayStatus,
  getLogWorkflowLabel,
  getTriggerIcon,
  LIST_KEYS_OWNER_SELECTOR,
  type LogStatus,
  parseDurationMs,
  resolveLogWorkflowId,
  RunStatusText,
  STATUS_CONFIG,
  TriggerLabel,
  workflowEditorPath,
} from './utils'

const LOGS_PER_PAGE = 50 as const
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

const TRIGGER_OPTIONS: ChipDropdownOption[] = getTriggerOptions().map((t) => ({
  value: t.value,
  label: t.label,
  icon: getTriggerIcon(t.value),
}))

const TIME_RANGE_OPTIONS: ComboboxOption[] = TIME_RANGES.map((value) => ({ value, label: value }))

/** A status option's colored dot; built once per tone at module scope. */
function colorDot(color: string) {
  return function ColorDot({ className }: { className?: string }) {
    return (
      <div
        className={cn(className, 'size-2 shrink-0 rounded-xs')}
        style={{ backgroundColor: color }}
      />
    )
  }
}

function WorkflowOptionIcon({ className }: { className?: string }) {
  return <Workflow className={cn(className, 'shrink-0 text-[var(--text-icon)]')} />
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
    searchQuery: urlSearchQuery,
    setSearchQuery: setUrlSearchQuery,
    triggers,
    resetFilters,
    setFolderIds,
    setTriggers,
  } = useLogFilters()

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
  const debouncedSearchQuery = useSearchFilterValue(urlSearchQuery, SEARCH_DEBOUNCE_MS).trim()

  const logsRef = useRef<WorkflowLogSummary[]>([])
  const selectedLogIndexRef = useRef(-1)
  const selectedLogIdRef = useRef<string | null>(null)
  const isSidebarOpenRef = useRef(false)
  const shouldScrollIntoViewRef = useRef(false)
  const shouldFocusRowRef = useRef(false)
  const resourceTableRef = useRef<ResourceTableHandle>(null)
  const logDetailsRef = useRef<HTMLDivElement>(null)
  const logsRefetchRef = useRef<() => Promise<unknown>>(async () => {})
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

  const {
    isOpen: contextMenuOpen,
    position: contextMenuPosition,
    handleContextMenu: openContextMenu,
    closeMenu: handleCloseContextMenu,
  } = useContextMenu()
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

  const logsQuery = useLogsSnapshot(workspaceId, logFilters)
  const logsBlocked = isBlockingQueryError(logsQuery)
  const logsData = logsBlocked ? undefined : logsQuery.data
  const newLogsQuery = useNewLogCount(
    workspaceId,
    logFilters,
    logsQuery.isPlaceholderData ? undefined : logsQuery.data?.pages[0]?.snapshotAt
  )
  const newLogCount = newLogsQuery.data ?? 0
  const hasChangedPage = logsQuery.data?.pages.some((page) => page.snapshotChanged) === true
  const snapshotUpdatesQuery = useLogSnapshotUpdates(
    workspaceId,
    logsQuery.isPlaceholderData ? undefined : logsQuery.data?.pages[0],
    { enabled: newLogCount === 0 && !hasChangedPage }
  )
  const hasSnapshotUpdates = snapshotUpdatesQuery.data || hasChangedPage

  const logs = useMemo(() => {
    return logsData?.pages?.flatMap((page) => page.logs) ?? []
  }, [logsData?.pages])

  const selectedLogIndex = selectedLogId ? logs.findIndex((l) => l.id === selectedLogId) : -1
  const selectedLogFromList = selectedLogIndex >= 0 ? logs[selectedLogIndex] : null
  const selectedDetail = readableData(selectedDetailQuery)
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

  logsRef.current = logs
  selectedLogIndexRef.current = selectedLogIndex
  selectedLogIdRef.current = selectedLogId
  isSidebarOpenRef.current = isSidebarOpen
  logsRefetchRef.current = () => logsQuery.refetch({ throwOnError: true })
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
      // A link to a run that is gone, or not this workspace's, says so and leaves the list as is.
      setPendingExecutionId(null)
      toastError("Couldn't open run", deepLinkQuery.error)
      void setExecutionId(null, executionIdWriteOptions)
    }
  }, [
    pendingExecutionId,
    deepLinkQuery.data,
    deepLinkQuery.isError,
    deepLinkQuery.error,
    setExecutionId,
  ])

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
    // The closing panel goes inert and drops focus; the run it showed takes it back. Focus
    // elsewhere (the search field, the sidebar) stays put.
    const active = document.activeElement
    const focusInPanel =
      !active || active === document.body || logDetailsRef.current?.contains(active)
    if (focusInPanel && selectedLogIdRef.current) {
      resourceTableRef.current?.focusRow(selectedLogIdRef.current)
    }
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
      setContextMenuLog(logs.find((l) => l.id === rowId) ?? null)
      openContextMenu(e)
    },
    [logs, openContextMenu]
  )

  const handleCopyLink = useCallback(() => {
    if (!contextMenuLog?.executionId) return
    const url = `${window.location.origin}/workspace/${workspaceId}/logs?executionId=${contextMenuLog.executionId}`
    void copyWithToast(url, 'link')
  }, [contextMenuLog, workspaceId])

  const handleOpenWorkflow = useCallback(() => {
    const wfId = contextMenuLog ? resolveLogWorkflowId(contextMenuLog) : null
    if (wfId) window.open(workflowEditorPath(workspaceId, wfId), '_blank')
  }, [contextMenuLog, workspaceId])

  const cancelExecution = useCancelExecution(workspaceId)
  const retryExecution = useRetryExecution()

  const handleCancelExecution = useCallback(async () => {
    const workflowId = contextMenuLog?.workflow?.id || contextMenuLog?.workflowId
    const executionId = contextMenuLog?.executionId
    if (!userPermissions.hasEditRole || !workflowId || !executionId) return

    try {
      await cancelExecution.mutateAsync({ workflowId, executionId })
      toast.success('Run stopped')
    } catch (error) {
      toastError("Couldn't stop run", error)
    }
  }, [contextMenuLog, userPermissions.hasEditRole])

  const retryLog = useCallback(
    async (log: WorkflowLogRow | null) => {
      const workflowId = log?.workflow?.id || log?.workflowId
      const executionId = log?.executionId
      if (!userPermissions.hasEditRole || !workflowId || !executionId) return

      try {
        await retryExecution.mutateAsync({ workflowId, executionId })
        toast.success('Run started')
      } catch (error) {
        toastError("Couldn't start run", error)
      }
    },
    [userPermissions.hasEditRole]
  )

  const handleRetryExecution = useCallback(() => {
    retryLog(contextMenuLog)
  }, [contextMenuLog, retryLog])

  const { canFixInChat, fixInChat } = useFixRunInChat(workspaceId)

  const handleFixInChat = useCallback(() => {
    if (contextMenuLog) fixInChat(contextMenuLog)
  }, [contextMenuLog, fixInChat])

  const handleRetrySidebarExecution = useCallback(() => {
    retryLog(selectedLog)
  }, [selectedLog, retryLog])

  useEffect(() => {
    if (!selectedLogId || !shouldScrollIntoViewRef.current) return
    shouldScrollIntoViewRef.current = false
    // Route through the virtualizer; a querySelector would miss windowed-out rows.
    if (shouldFocusRowRef.current) resourceTableRef.current?.focusRow(selectedLogId)
    else resourceTableRef.current?.scrollToRow(selectedLogId)
    shouldFocusRowRef.current = false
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
      await logsRefetchRef.current()
    } catch (error) {
      toastError("Couldn't refresh logs", error)
    } finally {
      setIsRefreshing(false)
    }
  }, [])

  useRegisterGlobalCommands(() => [{ id: 'logs-refresh', handler: () => handleRefresh() }])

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
      // Focus follows the highlight off a focused row, so Enter opens the row the arrows reached.
      const rowFocused = Boolean(target?.closest('[data-resource-row]'))

      if (currentIndex === -1 && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault()
        shouldScrollIntoViewRef.current = true
        shouldFocusRowRef.current = rowFocused
        dispatch({ type: 'SELECT_LOG', logId: currentLogs[0].id })
        return
      }

      if (e.key === 'ArrowUp' && !e.metaKey && !e.ctrlKey && currentIndex > 0) {
        e.preventDefault()
        shouldFocusRowRef.current = rowFocused
        handleNavigatePrevEvent()
      }

      if (
        e.key === 'ArrowDown' &&
        !e.metaKey &&
        !e.ctrlKey &&
        currentIndex < currentLogs.length - 1
      ) {
        e.preventDefault()
        shouldFocusRowRef.current = rowFocused
        handleNavigateNextEvent()
      }

      // A focused control keeps its own Enter (Previous, Close, Run again…).
      if (
        e.key === 'Enter' &&
        selectedLogIdRef.current &&
        !target?.closest('button, a, [role="button"], [role="switch"]')
      ) {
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

  const rows: ResourceRow[] = useMemo(
    () =>
      logs.map((log) => {
        const displayStatus = getDisplayStatus(log.status)
        const workflowName = getLogWorkflowLabel(log)

        const durationMs = parseDurationMs(log.duration)
        const durationText =
          durationMs != null ? formatDuration(durationMs, { precision: 2 }) : null

        const costCredits =
          typeof log.cost?.total === 'number' ? dollarsToCredits(log.cost.total) : null
        const costText = costCredits !== null ? countLabel(costCredits, 'credit') : null

        return {
          id: log.id,
          cells: {
            workflow: {
              label: workflowName,
            },
            date: timeCell(log.createdAt),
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
        <QueryLoadError query={selectedDetailQuery} fallback="Couldn't load log" />
      )}
      <LogDetails
        ref={logDetailsRef}
        log={selectedLog}
        isOpen={effectiveSidebarOpen}
        onClose={handleCloseSidebar}
        onNavigateNext={handleNavigateNext}
        onNavigatePrev={handleNavigatePrev}
        hasNext={selectedLogIndex >= 0 && selectedLogIndex < logs.length - 1}
        hasPrev={selectedLogIndex > 0}
        onRetryExecution={userPermissions.hasEditRole ? handleRetrySidebarExecution : undefined}
        isRetryPending={retryExecution.isPending}
        onActiveTabChange={handleActiveTabChange}
      />
    </>
  )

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
      const labels = triggers.map(
        (value) => TRIGGER_OPTIONS.find((option) => option.value === value)?.label ?? value
      )
      tags.push({ label: `Trigger: ${labels.join(', ')}`, onRemove: () => setTriggers([]) })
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
    <QueryLoadError query={logsQuery} fallback="Couldn't load logs" />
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
      value: urlSearchQuery,
      onChange: setUrlSearchQuery,
      placeholder: LOGS_SEARCH_PLACEHOLDER,
    }),
    [urlSearchQuery, setUrlSearchQuery]
  )

  const refreshAction = getLogsRefreshAction({
    newLogCount,
    hasUpdates: hasSnapshotUpdates,
    isRefreshing,
    onRefresh: handleRefresh,
  })

  return (
    <>
      <Resource>
        <Resource.Header title='Logs' />
        <Resource.Options
          search={searchConfig}
          aside={<LogsScopeControls />}
          trailing={refreshAction && <SettingsActionChip action={refreshAction} />}
          sort={sortConfig}
          filter={{
            content: <LogsFilterPanel />,
          }}
          filterTags={panelFilterTags}
        />
        {logsLoadError}
        <Resource.Table
          apiRef={resourceTableRef}
          virtualized
          columns={canViewCost ? LOG_COLUMNS : LOG_COLUMNS_WITHOUT_COST}
          rows={rows}
          emptyState={
            listState === 'empty' ? (
              'No logs yet'
            ) : listState === 'no-results' ? (
              <ResourceNoResults
                noun='logs'
                search={debouncedSearchQuery}
                filterCount={filterCount}
                onClear={resetFilters}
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
        onFixInChat={handleFixInChat}
        canFixInChat={contextMenuLog !== null && canFixInChat(contextMenuLog)}
        canEdit={userPermissions.hasEditRole}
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
  } = useLogFilters()

  const { data: allWorkflowList = [], isSuccess: workflowsLoaded } = useWorkflows(workspaceId)

  const selectedStatuses = level === 'all' || !level ? [] : level.split(',').filter(Boolean)

  const workflowOptions = allWorkflowList.map((w) => ({
    value: w.id,
    label: w.name,
    icon: WorkflowOptionIcon,
  }))
  // A filtered workflow that's since been deleted stays listed, so the chip names it and it can be unchecked.
  if (workflowsLoaded) {
    for (const id of workflowIds) {
      if (!workflowOptions.some((option) => option.value === id)) {
        workflowOptions.push({ value: id, label: DELETED_WORKFLOW_LABEL, icon: WorkflowOptionIcon })
      }
    }
  }

  return (
    <>
      <DateRangeFilter
        variant='ghost'
        options={TIME_RANGE_OPTIONS}
        customValue='Custom range'
        value={timeRange}
        startDate={startDate}
        endDate={endDate}
        showTime
        onPresetChange={(val) => {
          if (isTimeRange(val)) setTimeRange(val)
        }}
        onRangeChange={setDateRange}
      />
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
    // A muted dot would look the same for every settled status, so those carry no dot.
    icon:
      STATUS_CONFIG[status].tone === 'settled'
        ? undefined
        : colorDot(STATUS_TONE_COLOR[STATUS_CONFIG[status].tone]),
  }))

/** The narrower filters behind the Filter button (folder, trigger) and the one clear. */
function LogsFilterPanel() {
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
    searchQuery,
    resetFilters,
  } = useLogFilters()

  const { data: folders = {} } = useFolderMap(workspaceId)
  const folderList = Object.values(folders).filter((f) => f.workspaceId === workspaceId)

  const folderOptions: ChipDropdownOption[] = folderList.map((f) => ({
    value: f.id,
    label: f.name,
  }))

  const folderDisplayLabel =
    folderIds.length === 0
      ? 'All folders'
      : folderIds.length === 1
        ? folderList.find((f) => f.id === folderIds[0])?.name || '1 selected'
        : `${folderIds.length} folders`

  const triggerDisplayLabel =
    triggers.length === 0
      ? 'All triggers'
      : triggers.length === 1
        ? TRIGGER_OPTIONS.find((t) => t.value === triggers[0])?.label || '1 selected'
        : `${triggers.length} triggers`

  const filtersActive = hasActiveFilters({
    timeRange,
    level,
    workflowIds,
    folderIds,
    triggers,
    searchQuery,
  })

  return (
    <ResourceFilterPanel>
      <ResourceFilterSection label='Folder'>
        <ChipDropdown
          aria-label='Folder'
          options={folderOptions}
          multiple
          value={folderIds}
          onChange={setFolderIds}
          displayLabel={folderDisplayLabel}
          allLabel='All folders'
          searchable
          searchPlaceholder='Search folders…'
          align='start'
          fullWidth
        />
      </ResourceFilterSection>
      <ResourceFilterSection label='Trigger'>
        <ChipDropdown
          aria-label='Trigger'
          options={TRIGGER_OPTIONS}
          multiple
          value={triggers}
          onChange={setTriggers}
          displayLabel={triggerDisplayLabel}
          allLabel='All triggers'
          searchable
          searchPlaceholder='Search triggers…'
          align='start'
          fullWidth
        />
      </ResourceFilterSection>
      {filtersActive && (
        <Chip fullWidth className='justify-center' onClick={resetFilters}>
          Clear filters
        </Chip>
      )}
    </ResourceFilterPanel>
  )
}
