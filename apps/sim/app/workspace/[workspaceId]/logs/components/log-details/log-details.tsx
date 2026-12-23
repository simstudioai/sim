'use client'

import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  Button,
  Chip,
  ChipSwitch,
  cn,
  Code,
  CopyButton,
  DetailsPanel,
  DropdownMenuItem,
  DropdownMenuSeparator,
  Duplicate,
  focusRingClass,
  PositionedMenu,
  Redo,
  Search as SearchIcon,
  useCopyToClipboard,
} from '@sim/emcn'
import { ArrowUpRight, ChevronUp, Search, Workflow, Wrench, X } from '@sim/emcn/icons'
import { formatDuration } from '@sim/utils/formatting'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { createPortal } from 'react-dom'
import { ResourceLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui/loading-status'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type { WorkflowLogRow } from '@/lib/api/contracts/logs'
import { BASE_EXECUTION_CHARGE } from '@/lib/billing/constants'
import { apportionCredits, dollarsToCredits } from '@/lib/billing/credits/conversion'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { MothershipHandoffStorage } from '@/lib/core/utils/browser-storage'
import { formatDayTime } from '@/lib/core/utils/date-display'
import { filterHiddenOutputKeys } from '@/lib/logs/execution/trace-spans/trace-spans'
import { isTerminalWorkflowExecutionStatus, type TraceSpan } from '@/lib/logs/types'
import { sendMothershipMessage } from '@/lib/mothership/events'
import { FindBar } from '@/app/workspace/[workspaceId]/components/find-bar'
import { FileCards } from '@/app/workspace/[workspaceId]/logs/components/log-details/components/file-download'
import { TraceView } from '@/app/workspace/[workspaceId]/logs/components/log-details/components/trace-view'
import { useLogDetailsResize } from '@/app/workspace/[workspaceId]/logs/hooks'
import {
  logDetailsTabParam,
  logDetailsTabUrlKeys,
} from '@/app/workspace/[workspaceId]/logs/search-params'
import {
  getDisplayStatus,
  getLogWorkflowLabel,
  resolveLogWorkflowId,
  RunStatusText,
  TriggerLabel,
  workflowEditorPath,
} from '@/app/workspace/[workspaceId]/logs/utils'
import { useLogTraceSpans } from '@/hooks/queries/logs'
import { useCodeViewerFeatures } from '@/hooks/use-code-viewer'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { formatCost } from '@/providers/utils'
import type { ChatContext } from '@/stores/panel'

/**
 * Renders an already-apportioned integer credit value. `dollars` is only used
 * to distinguish a genuine zero ("0 credits") from a sub-credit charge that
 * rounded down to zero ("<1 credit"); the credit figure itself is authoritative.
 */
function creditLabel(credits: number, dollars: number): string {
  if (credits <= 0) return dollars > 0 ? '<1 credit' : '0 credits'
  return `${credits.toLocaleString()} ${credits === 1 ? 'credit' : 'credits'}`
}

/** The run a log's files download through, once it has finished and still names a workflow. */
function finishedRunOf(log: WorkflowLogRow) {
  if (!log.workflowId || !log.executionId || !log.status) return undefined
  if (!isTerminalWorkflowExecutionStatus(log.status)) return undefined
  return { workflowId: log.workflowId, executionId: log.executionId }
}

const WorkflowOutputSection = memo(
  function WorkflowOutputSection({ output }: { output: Record<string, unknown> }) {
    const contentRef = useRef<HTMLDivElement>(null)
    const { copy } = useCopyToClipboard()

    const [isContextMenuOpen, setIsContextMenuOpen] = useState(false)
    const [contextMenuPosition, setContextMenuPosition] = useState({ x: 0, y: 0 })

    const {
      isSearchActive,
      searchQuery,
      setSearchQuery,
      matchCount,
      currentMatchIndex,
      activateSearch,
      closeSearch,
      goToNextMatch,
      goToPreviousMatch,
      handleMatchCountChange,
      searchInputRef,
    } = useCodeViewerFeatures({ contentRef })

    const jsonString = useMemo(() => JSON.stringify(output, null, 2), [output])

    function handleContextMenu(e: React.MouseEvent) {
      e.preventDefault()
      e.stopPropagation()
      setContextMenuPosition({ x: e.clientX, y: e.clientY })
      setIsContextMenuOpen(true)
    }

    function handleCopy() {
      copy(jsonString)
      setIsContextMenuOpen(false)
    }

    function handleSearch() {
      activateSearch()
      setIsContextMenuOpen(false)
    }

    return (
      <div className='relative flex min-w-0 flex-col overflow-hidden'>
        <div ref={contentRef} onContextMenu={handleContextMenu} className='relative'>
          <Code.Viewer
            code={jsonString}
            language='json'
            className='max-h-[300px] min-h-0 max-w-full rounded-md border-0 bg-[var(--surface-code)]! [word-break:break-all]'
            wrapText
            searchQuery={isSearchActive ? searchQuery : undefined}
            currentMatchIndex={currentMatchIndex}
            onMatchCountChange={handleMatchCountChange}
          />
          {/* Glass action buttons overlay */}
          {!isSearchActive && (
            <div className='absolute top-[7px] right-[6px] z-10 flex gap-1'>
              <CopyButton value={jsonString} variant='default' />
              <Chip
                aria-label='Search'
                type='button'
                variant='border-shadow'
                size='sm'
                iconOnly
                onClick={(e) => {
                  e.stopPropagation()
                  activateSearch()
                }}
                leftIcon={Search}
              />
            </div>
          )}
        </div>

        {/* Search Overlay */}
        {isSearchActive && (
          <div role='presentation' className='contents' onClick={(e) => e.stopPropagation()}>
            <FindBar
              ariaLabel='Find in output'
              query={searchQuery}
              onQueryChange={setSearchQuery}
              onNext={goToNextMatch}
              onPrev={goToPreviousMatch}
              onClose={closeSearch}
              count={matchCount}
              currentIndex={currentMatchIndex}
              truncated={false}
              isLoading={false}
              inputRef={searchInputRef}
            />
          </div>
        )}

        {/* Context Menu - rendered in portal to avoid transform/overflow clipping */}
        {typeof document !== 'undefined' &&
          createPortal(
            <PositionedMenu
              open={isContextMenuOpen}
              position={contextMenuPosition}
              onClose={() => setIsContextMenuOpen(false)}
            >
              <DropdownMenuItem onSelect={handleCopy}>
                <Duplicate />
                Copy
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={handleSearch}>
                <SearchIcon />
                Search
              </DropdownMenuItem>
            </PositionedMenu>,
            document.body
          )}
      </div>
    )
  },
  (prev, next) => prev.output === next.output
)

export type LogDetailsTab = 'overview' | 'trace'

const LOG_DETAILS_TABS: { value: LogDetailsTab; label: string }[] = [
  { value: 'overview', label: 'Overview' },
  { value: 'trace', label: 'Trace' },
]

interface LogDetailsContentProps {
  log: WorkflowLogRow
  onActiveTabChange?: (tab: LogDetailsTab) => void
  /**
   * The side panel's own controls (retry, previous, next, close). Given, the content renders the
   * panel header with the run's actions before them; without it (embedded in Chat) the run's
   * actions sit beside the tabs.
   */
  panelControls?: ReactNode
}

export function LogDetailsContent({
  log,
  onActiveTabChange,
  panelControls,
}: LogDetailsContentProps) {
  const [activeTab, setActiveTab] = useQueryState(logDetailsTabParam.key, {
    ...logDetailsTabParam.parser,
    ...logDetailsTabUrlKeys,
  })
  const { chatEnabled } = useDeploymentShape()

  const scrollAreaRef = useRef<HTMLDivElement>(null)

  const router = useRouter()
  const { workspaceId } = useParams<{ workspaceId: string }>()

  const { isCapabilityAllowed } = usePermissionConfig()
  const canViewTrace = isCapabilityAllowed('logs.trace_spans')

  const isInitialTabMountRef = useRef(true)
  /**
   * Honors a deep-linked tab on first mount; resets to overview only when
   * switching to a different log.
   */
  useEffect(() => {
    if (isInitialTabMountRef.current) {
      isInitialTabMountRef.current = false
    } else {
      setActiveTab('overview')
    }
    if (scrollAreaRef.current) {
      scrollAreaRef.current.scrollTop = 0
    }
    // stable nuqs setter; reset tab when switching logs
  }, [log.id])

  const isLikelyExecution = !!log.executionId && log.trigger !== 'mothership'
  const isWorkflowExecutionLog =
    (log.trigger === 'manual' && !!log.duration) || !!log.executionData?.traceSpans

  /** Null when the label renders as static text rather than a link. */
  const openableWorkflowId = resolveLogWorkflowId(log)

  const workflowLabel = getLogWorkflowLabel(log)

  const hasCostInfo = !!(isWorkflowExecutionLog && log.cost)
  const showTraceTab = canViewTrace && isLikelyExecution

  const resolvedTab: LogDetailsTab = activeTab === 'trace' && !showTraceTab ? 'overview' : activeTab

  const traceContent = useLogTraceSpans(log, workspaceId, resolvedTab === 'trace')
  // The contract schema makes duration/startTime optional for legacy persisted JSON; runtime data always supplies them.
  const traceSpans = (traceContent.status === 'ready' ? traceContent.traceSpans : undefined) as
    TraceSpan[] | undefined

  useLayoutEffect(() => {
    onActiveTabChange?.(resolvedTab)
  }, [resolvedTab, onActiveTabChange])

  const workflowOutput = useMemo(() => {
    const executionData = log.executionData as { finalOutput?: Record<string, unknown> } | undefined
    if (!executionData?.finalOutput) return null
    return filterHiddenOutputKeys(executionData.finalOutput) as Record<string, unknown>
  }, [log.executionData])

  const workflowInput = useMemo(() => {
    const executionData = log.executionData as { workflowInput?: unknown } | undefined
    const raw = executionData?.workflowInput
    if (raw === undefined || raw === null) return null
    if (typeof raw === 'object' && !Array.isArray(raw)) {
      return raw as Record<string, unknown>
    }
    return { input: raw } as Record<string, unknown>
  }, [log.executionData])

  // Cost breakdown, sourced solely from the usage_log ledger (single source of
  // truth). Line items (Base Run / per-model / per-integration) get integer
  // credits apportioned with a single round at the total so rows always
  // reconcile (never round-then-sum, which drifts). Pre-ledger runs that only
  // have the cost_total projection show the total alone — no itemization, no
  // parallel jsonb reconstruction.
  const costBreakdown = useMemo((): {
    rows: Array<{ key: string; label: string; credits: number; dollars: number }>
    totalCredits: number
    totalDollars: number
    tokens: { input: number; output: number }
  } | null => {
    const ledger = log.costLedger
    if (ledger && ledger.items.length > 0) {
      const credits = apportionCredits(
        ledger.items.map((item, i) => ({ key: String(i), dollars: item.cost }))
      )
      const rows = ledger.items.map((item, i) => ({
        key: String(i),
        label:
          item.category === 'fixed' && item.description === 'execution_fee'
            ? 'Base run'
            : item.description,
        credits: credits[String(i)] ?? 0,
        dollars: item.cost,
      }))
      return {
        rows,
        totalCredits: dollarsToCredits(ledger.total),
        totalDollars: ledger.total,
        tokens: {
          input: ledger.items.reduce((s, it) => s + (it.inputTokens ?? 0), 0),
          output: ledger.items.reduce((s, it) => s + (it.outputTokens ?? 0), 0),
        },
      }
    }

    // Total-only (pre-ledger runs with just the cost_total projection).
    const total = log.cost?.total
    if (total == null) return null
    return {
      rows: [],
      totalCredits: dollarsToCredits(total),
      totalDollars: total,
      tokens: { input: 0, output: 0 },
    }
  }, [log.costLedger, log.cost])

  const logStatus = getDisplayStatus(log.status)

  /**
   * Troubleshooting hands the failed run off to Chat, tagging it by
   * `executionId`. A real Chat run can't be debugged from inside itself, so
   * mothership-triggered logs are excluded — `isLikelyExecution` already encodes
   * "has an executionId and isn't a mothership run".
   */
  const canTroubleshoot = chatEnabled && log.status === 'failed' && isLikelyExecution

  /**
   * Hands the failed run to Chat. When a chat is already mounted (e.g. the run
   * is being viewed inside Chat's resource panel) it consumes the tagged
   * message directly; otherwise a one-shot handoff is persisted and we navigate
   * to a fresh chat that picks it up on mount. Navigation is gated on a
   * successful store, so a failed write never strands the user on an empty chat.
   */
  const handleTroubleshoot = useCallback(() => {
    if (!log.executionId) return
    const workflowName = log.workflow?.name?.trim() || null
    const context: ChatContext = {
      kind: 'logs',
      executionId: log.executionId,
      label: workflowName ?? 'this run',
    }
    const message = workflowName
      ? `The "${workflowName}" workflow run failed. Investigate the error in this run and help me fix it.`
      : 'This workflow run failed. Investigate the error in this run and help me fix it.'
    if (sendMothershipMessage({ content: message, contexts: [context] })) return
    if (MothershipHandoffStorage.store({ message, contexts: [context] }, workspaceId)) {
      router.push(`/workspace/${workspaceId}/home`)
    }
  }, [log.executionId, log.workflow?.name, workspaceId, router])

  const runActions = (
    <>
      {canTroubleshoot && (
        <Button
          variant='ghost'
          size='icon-sm'
          onClick={handleTroubleshoot}
          aria-label='Fix in chat'
        >
          <Wrench className='size-3.5' />
        </Button>
      )}
    </>
  )

  return (
    <>
      {panelControls !== undefined && (
        <div className='flex items-center justify-between'>
          <h2 className='text-sm text-[var(--text-primary)]'>Log details</h2>
          <div className='flex items-center gap-0.5'>
            {runActions}
            {panelControls}
          </div>
        </div>
      )}
      <div className='mt-4 flex min-h-0 flex-1 flex-col'>
        <div className='flex shrink-0 items-center justify-between gap-2'>
          <ChipSwitch
            className='shrink-0'
            options={showTraceTab ? LOG_DETAILS_TABS : LOG_DETAILS_TABS.slice(0, 1)}
            value={resolvedTab}
            onChange={setActiveTab}
            aria-label='Log details view'
          />
          {panelControls === undefined && (
            <div className='flex items-center gap-0.5'>{runActions}</div>
          )}
        </div>

        {/* Overview Tab */}
        {resolvedTab === 'overview' && (
          <div ref={scrollAreaRef} className='mt-4 min-h-0 flex-1 overflow-y-auto'>
            <div className='flex flex-col gap-2.5 pb-4'>
              {/* Timestamp + Workflow header */}
              <div className='grid grid-cols-2 gap-x-3 pb-0.5'>
                <div className='flex min-w-0 flex-col gap-0.5'>
                  <span className='text-caption text-[var(--text-muted)]'>Timestamp</span>
                  <span className='text-sm text-[var(--text-muted)] tabular-nums'>
                    {formatDayTime(log.createdAt)}
                  </span>
                </div>
                <div className='flex min-w-0 flex-col gap-0.5'>
                  <span className='text-caption text-[var(--text-muted)]'>
                    {log.trigger === 'mothership' ? 'Job' : 'Workflow'}
                  </span>
                  {openableWorkflowId ? (
                    <Link
                      href={workflowEditorPath(workspaceId, openableWorkflowId)}
                      target='_blank'
                      rel='noopener noreferrer'
                      prefetch={false}
                      className={cn(
                        'group -mx-1.5 -my-0.5 flex w-fit max-w-[calc(100%+0.75rem)] min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors hover-hover:bg-[var(--surface-hover)]',
                        focusRingClass
                      )}
                    >
                      <span className='inline-grid size-3.5 shrink-0 place-items-center'>
                        <Workflow className='col-start-1 row-start-1 size-3.5 text-[var(--text-icon)] opacity-100 blur-none transition-[opacity,filter,transform] duration-200 ease-in-out group-hover:scale-[0.25] group-hover:opacity-0 group-hover:blur-[2px] group-focus-visible:scale-[0.25] group-focus-visible:opacity-0 group-focus-visible:blur-[2px] motion-reduce:transition-none' />
                        <ArrowUpRight className='col-start-1 row-start-1 size-3.5 scale-[0.25] text-[var(--text-icon)] opacity-0 blur-[2px] transition-[opacity,filter,transform] duration-200 ease-in-out group-hover:scale-100 group-hover:opacity-100 group-hover:blur-none group-focus-visible:scale-100 group-focus-visible:opacity-100 group-focus-visible:blur-none motion-reduce:transition-none' />
                      </span>
                      <span className='min-w-0 truncate text-sm text-[var(--text-muted)] transition-colors group-hover:text-[var(--text-primary)] group-focus-visible:text-[var(--text-primary)]'>
                        {workflowLabel}
                      </span>
                      <span className='sr-only'>(opens in a new tab)</span>
                    </Link>
                  ) : (
                    <div className='flex min-w-0 items-center gap-1.5'>
                      <Workflow className='size-3.5 shrink-0 text-[var(--text-icon)]' />
                      <span className='min-w-0 truncate text-sm text-[var(--text-muted)]'>
                        {workflowLabel}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Details Section */}
              <div className='divide-y divide-[var(--border)] overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface-2)] dark:bg-transparent'>
                {log.executionId && (
                  <div className='flex h-10 min-w-0 items-center justify-between gap-4 px-3'>
                    <span className='shrink-0 text-caption text-[var(--text-muted)]'>Run ID</span>
                    <div className='flex min-w-0 items-center gap-1'>
                      <span className='min-w-0 truncate text-caption text-[var(--text-muted)] tabular-nums'>
                        {log.executionId}
                      </span>
                      <CopyButton value={log.executionId} label='Copy run ID' />
                    </div>
                  </div>
                )}

                <div className='flex h-10 items-center justify-between px-3'>
                  <span className='text-caption text-[var(--text-muted)]'>Status</span>
                  <RunStatusText status={logStatus} className='text-caption' />
                </div>

                {/* Trigger */}
                <div className='flex h-10 items-center justify-between px-3'>
                  <span className='text-caption text-[var(--text-muted)]'>Trigger</span>
                  {log.trigger ? (
                    <TriggerLabel trigger={log.trigger} className='text-caption' />
                  ) : (
                    <span className='text-caption text-[var(--text-muted)]'>None</span>
                  )}
                </div>

                {/* Duration */}
                <div className='flex h-10 items-center justify-between px-3'>
                  <span className='text-caption text-[var(--text-muted)]'>Duration</span>
                  <span className='text-caption text-[var(--text-muted)] tabular-nums'>
                    {formatDuration(log.duration, { precision: 2 }) || '—'}
                  </span>
                </div>

                {/* Version */}
                {log.deploymentVersion && (
                  <div className='flex h-10 items-center gap-2 px-3'>
                    <span className='shrink-0 text-caption text-[var(--text-muted)]'>Version</span>
                    <div className='flex w-0 flex-1 justify-end'>
                      <span className='truncate text-caption text-[var(--text-muted)]'>
                        {log.deploymentVersionName || `v${log.deploymentVersion}`}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Workflow input */}
              {isWorkflowExecutionLog && workflowInput && canViewTrace && (
                <div className='flex flex-col gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2 dark:bg-transparent'>
                  <span className='text-caption text-[var(--text-muted)]'>Workflow input</span>
                  <WorkflowOutputSection output={workflowInput} />
                </div>
              )}

              {/* Workflow output */}
              {isWorkflowExecutionLog && workflowOutput && canViewTrace && (
                <div className='flex flex-col gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2 dark:bg-transparent'>
                  <span
                    className={cn(
                      'text-caption',
                      workflowOutput.error ? 'text-[var(--text-error)]' : 'text-[var(--text-muted)]'
                    )}
                  >
                    Workflow output
                  </span>
                  <WorkflowOutputSection output={workflowOutput} />
                </div>
              )}

              {/* Files */}
              {log.files && log.files.length > 0 && (
                <FileCards files={log.files} isExecutionFile run={finishedRunOf(log)} />
              )}

              {/* Cost Breakdown */}
              {hasCostInfo && costBreakdown && (
                <div className='divide-y divide-[var(--border)] overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface-2)] dark:bg-transparent'>
                  {costBreakdown.rows.map((row) => (
                    <div key={row.key} className='flex h-10 items-center justify-between px-3'>
                      <span className='min-w-0 truncate text-caption text-[var(--text-muted)]'>
                        {row.label}
                      </span>
                      <span className='shrink-0 text-caption text-[var(--text-muted)] tabular-nums'>
                        {creditLabel(row.credits, row.dollars)}
                      </span>
                    </div>
                  ))}
                  <div className='flex h-10 items-center justify-between px-3'>
                    <span className='text-caption text-[var(--text-muted)]'>Total</span>
                    <span className='text-caption text-[var(--text-primary)] tabular-nums'>
                      {creditLabel(costBreakdown.totalCredits, costBreakdown.totalDollars)}
                    </span>
                  </div>
                  {(costBreakdown.tokens.input > 0 || costBreakdown.tokens.output > 0) && (
                    <div className='flex h-10 items-center justify-between px-3'>
                      <span className='text-caption text-[var(--text-muted)]'>Tokens</span>
                      <span className='text-caption text-[var(--text-muted)] tabular-nums'>
                        {costBreakdown.tokens.input} in · {costBreakdown.tokens.output} out
                      </span>
                    </div>
                  )}
                  <div className='px-3 py-2'>
                    <p className='text-caption text-[var(--text-muted)]'>
                      Total includes a {formatCost(BASE_EXECUTION_CHARGE)} base charge plus model
                      and tool usage.
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Trace Tab */}
        {showTraceTab && resolvedTab === 'trace' && (
          <div className='mt-3 min-h-0 flex-1 overflow-hidden focus-visible:outline-hidden'>
            {traceContent.status === 'loading' ? (
              <div className='flex h-full'>
                <LoadingStatus>Loading trace…</LoadingStatus>
              </div>
            ) : traceContent.status === 'error' ? (
              <ResourceLoadError
                message={getUserFacingErrorMessage(traceContent.error, "Couldn't load the log")}
                onRetry={traceContent.retry}
                isRetrying={traceContent.isRetrying}
              />
            ) : traceSpans?.length ? (
              <TraceView traceSpans={traceSpans} runCostDollars={log.cost?.total} />
            ) : (
              <p className='px-3 py-2 text-sm text-[var(--text-muted)]'>No trace for this run</p>
            )}
          </div>
        )}
      </div>
    </>
  )
}

interface LogDetailsProps {
  log: WorkflowLogRow | null
  isOpen: boolean
  onClose: () => void
  onNavigateNext?: () => void
  onNavigatePrev?: () => void
  hasNext?: boolean
  hasPrev?: boolean
  /** Run again; left out for someone who can't edit, which hides the button. */
  onRetryExecution?: () => void
  isRetryPending?: boolean
  /** Set while the connection pauses editing: Run again stays, disabled with this reason. */
  editPausedReason?: string
  onActiveTabChange?: (tab: LogDetailsTab) => void
}

export const LogDetails = memo(function LogDetails({
  log,
  isOpen,
  onClose,
  onNavigateNext,
  onNavigatePrev,
  hasNext = false,
  hasPrev = false,
  onRetryExecution,
  isRetryPending = false,
  editPausedReason,
  onActiveTabChange,
}: LogDetailsProps) {
  const activeTabRef = useRef<LogDetailsTab>('overview')

  const handleActiveTabChange = useCallback(
    (tab: LogDetailsTab) => {
      activeTabRef.current = tab
      onActiveTabChange?.(tab)
    },
    [onActiveTabChange]
  )

  const { width, resize } = useLogDetailsResize()

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose()
      }

      if (!isOpen) return

      // Trace tab owns arrow keys for span navigation.
      if (activeTabRef.current === 'trace') return

      if (e.key === 'ArrowUp' && hasPrev && onNavigatePrev) {
        e.preventDefault()
        onNavigatePrev()
      }

      if (e.key === 'ArrowDown' && hasNext && onNavigateNext) {
        e.preventDefault()
        onNavigateNext()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onClose, hasPrev, hasNext, onNavigatePrev, onNavigateNext])

  return (
    <DetailsPanel
      open={isOpen}
      width={width}
      resize={{ ...resize, label: 'Resize log details panel' }}
      aria-label='Log details sidebar'
    >
      {log && (
        <div className='flex h-full flex-col px-3.5 pt-3'>
          <LogDetailsContent
            log={log}
            panelControls={
              <>
                {onRetryExecution &&
                  log.status === 'failed' &&
                  (log.workflow?.id || log.workflowId) &&
                  log.trigger !== 'mothership' && (
                    <Button
                      variant='ghost'
                      size='icon-sm'
                      onClick={onRetryExecution}
                      disabled={Boolean(editPausedReason) || isRetryPending}
                      disabledReason={editPausedReason}
                      aria-label='Run again'
                    >
                      <Redo className='size-3.5' />
                    </Button>
                  )}
                <Button
                  variant='ghost'
                  size='icon-sm'
                  onClick={() => hasPrev && onNavigatePrev?.()}
                  disabled={!hasPrev}
                  aria-label='Previous log'
                >
                  <ChevronUp className='size-3.5' />
                </Button>
                <Button
                  variant='ghost'
                  size='icon-sm'
                  onClick={() => hasNext && onNavigateNext?.()}
                  disabled={!hasNext}
                  aria-label='Next log'
                >
                  <ChevronUp className='size-3.5 rotate-180' />
                </Button>
                <Button variant='ghost' size='icon-sm' onClick={onClose} aria-label='Close'>
                  <X className='size-3.5' />
                </Button>
              </>
            }
            onActiveTabChange={handleActiveTabChange}
          />
        </div>
      )}
    </DetailsPanel>
  )
})
