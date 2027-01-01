'use client'

import { memo, type ReactNode, type Ref, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import {
  Button,
  Chip,
  ChipSwitch,
  cn,
  CopyButton,
  DetailsPanel,
  focusRingClass,
  isOverlayOpen,
  Redo,
  Tooltip,
} from '@sim/emcn'
import { ChevronDown, ChevronUp, Workflow, Wrench, X } from '@sim/emcn/icons'
import { formatCount, formatDuration } from '@sim/utils/formatting'
import { isRecordLike } from '@sim/utils/object'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { ResourceLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type { WorkflowLogRow } from '@/lib/api/contracts/logs'
import { BASE_EXECUTION_CHARGE } from '@/lib/billing/constants'
import {
  apportionCredits,
  dollarsToCredits,
  formatCreditsLabel,
} from '@/lib/billing/credits/conversion'
import { formatDayTime } from '@/lib/core/utils/date-display'
import { filterHiddenOutputKeys } from '@/lib/logs/execution/trace-spans/trace-spans'
import { isTerminalWorkflowExecutionStatus, type TraceSpan } from '@/lib/logs/types'
import { useDetailsPanelResize } from '@/app/workspace/[workspaceId]/components/details-panel/use-details-panel-resize'
import { FileCards } from '@/app/workspace/[workspaceId]/logs/components/log-details/components/file-download'
import { SearchableCodeViewer } from '@/app/workspace/[workspaceId]/logs/components/log-details/components/searchable-code-viewer'
import {
  findLeafErrorSpan,
  TraceView,
} from '@/app/workspace/[workspaceId]/logs/components/log-details/components/trace-view'
import { useFixRunInChat } from '@/app/workspace/[workspaceId]/logs/hooks/use-fix-run-in-chat'
import {
  logDetailsTabParam,
  logDetailsTabUrlKeys,
} from '@/app/workspace/[workspaceId]/logs/search-params'
import {
  getDisplayStatus,
  getLogWorkflowLabel,
  isRetryableLog,
  resolveLogWorkflowId,
  RunStatusText,
  TriggerLabel,
  workflowEditorPath,
} from '@/app/workspace/[workspaceId]/logs/utils'
import { useLogTraceSpans } from '@/hooks/queries/logs'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { formatCost } from '@/providers/utils'

/**
 * Renders an already-apportioned integer credit value. `dollars` is only used
 * to distinguish a genuine zero ("0 credits") from a sub-credit charge that
 * rounded down to zero ("<1 credit"); the credit figure itself is authoritative.
 */
function creditLabel(credits: number, dollars: number): string {
  if (credits <= 0) return dollars > 0 ? '<1 credit' : '0 credits'
  return formatCreditsLabel(credits)
}

/** The run a log's files download through, once it has finished and still names a workflow. */
function finishedRunOf(log: WorkflowLogRow) {
  if (!log.workflowId || !log.executionId || !log.status) return undefined
  if (!isTerminalWorkflowExecutionStatus(log.status)) return undefined
  return { workflowId: log.workflowId, executionId: log.executionId }
}

/**
 * Why a failed run failed, in words: the run's own error, else the failing span's once the trace
 * has loaded.
 */
function runFailureMessage(
  finalOutput: unknown,
  traceSpans: TraceSpan[] | undefined
): string | null {
  if (isRecordLike(finalOutput) && typeof finalOutput.error === 'string') {
    const error = finalOutput.error.trim()
    if (error) return error
  }
  const span = traceSpans ? findLeafErrorSpan(traceSpans) : null
  if (!span) return null
  if (span.errorMessage?.trim()) return span.errorMessage.trim()
  const spanError = isRecordLike(span.output) ? span.output.error : undefined
  return typeof spanError === 'string' && spanError.trim() ? spanError.trim() : null
}

const WorkflowOutputSection = memo(
  function WorkflowOutputSection({ output }: { output: Record<string, unknown> }) {
    const jsonString = useMemo(() => JSON.stringify(output, null, 2), [output])
    return (
      <div className='relative flex min-w-0 flex-col overflow-hidden'>
        <SearchableCodeViewer code={jsonString} className='max-h-75 min-h-0' />
      </div>
    )
  },
  (prev, next) => prev.output === next.output
)

type LogDetailsTab = 'overview' | 'trace'

const LOG_DETAILS_TABS: { value: LogDetailsTab; label: string }[] = [
  { value: 'overview', label: 'Overview' },
  { value: 'trace', label: 'Trace' },
]

interface LogDetailsContentProps {
  log: WorkflowLogRow
  onActiveTabChange?: (tab: LogDetailsTab) => void
  /** The side panel's own controls (previous, next, close). Given, the content renders the panel header. */
  panelControls?: ReactNode
  /** Run again; left out for someone who can't edit, which hides the action. */
  onRetryExecution?: () => void
  isRetryPending?: boolean
}

export function LogDetailsContent({
  log,
  onActiveTabChange,
  panelControls,
  onRetryExecution,
  isRetryPending = false,
}: LogDetailsContentProps) {
  const [activeTab, setActiveTab] = useQueryState(logDetailsTabParam.key, {
    ...logDetailsTabParam.parser,
    ...logDetailsTabUrlKeys,
  })
  const scrollAreaRef = useRef<HTMLDivElement>(null)

  const { workspaceId } = useParams<{ workspaceId: string }>()
  const { canFixInChat, fixInChat } = useFixRunInChat(workspaceId)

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
    const raw = log.executionData?.finalOutput
    if (!raw) return null
    const output = filterHiddenOutputKeys(raw)
    return isRecordLike(output) ? output : { output }
  }, [log.executionData])

  const workflowInput = useMemo(() => {
    const raw = log.executionData?.workflowInput
    if (raw === undefined || raw === null) return null
    return isRecordLike(raw) ? raw : { input: raw }
  }, [log.executionData])

  // Cost breakdown, sourced solely from the usage_log ledger (single source of
  // truth). Line items (Base run / per-model / per-integration) get integer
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

  const canTroubleshoot = canFixInChat(log)
  const canRunAgain = !!onRetryExecution && isRetryableLog(log)
  const failureMessage =
    log.status === 'failed' && canViewTrace
      ? runFailureMessage(log.executionData?.finalOutput, traceSpans)
      : null
  const showFailure =
    log.status === 'failed' && (!!failureMessage || canTroubleshoot || canRunAgain)

  return (
    <>
      {panelControls !== undefined && (
        <div className='flex items-center justify-between'>
          <h2 className='text-sm text-[var(--text-primary)]'>Log details</h2>
          <div className='flex items-center gap-0.5'>{panelControls}</div>
        </div>
      )}
      <div className='mt-4 flex min-h-0 flex-1 flex-col'>
        <ChipSwitch
          className='shrink-0 self-start'
          options={showTraceTab ? LOG_DETAILS_TABS : LOG_DETAILS_TABS.slice(0, 1)}
          value={resolvedTab}
          onChange={setActiveTab}
          aria-label='Log details view'
        />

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
                      <Workflow className='size-3.5 shrink-0 text-[var(--text-icon)]' />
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

              {showFailure && (
                <div className='flex flex-col gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-detail-card)] px-2.5 py-2'>
                  <span className='text-caption text-[var(--text-error)]'>Error</span>
                  {failureMessage && (
                    <p className='max-h-30 overflow-y-auto text-sm break-words whitespace-pre-wrap text-[var(--text-primary)]'>
                      {failureMessage}
                    </p>
                  )}
                  {(canTroubleshoot || canRunAgain) && (
                    <div className='flex flex-wrap items-center gap-1.5'>
                      {canTroubleshoot && (
                        <Chip size='sm' leftIcon={Wrench} onClick={() => fixInChat(log)}>
                          Fix in chat
                        </Chip>
                      )}
                      {canRunAgain && (
                        <Chip
                          size='sm'
                          leftIcon={Redo}
                          onClick={onRetryExecution}
                          disabled={isRetryPending}
                        >
                          {isRetryPending ? 'Starting…' : 'Run again'}
                        </Chip>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Details Section */}
              <div className='divide-y divide-[var(--border)] overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface-detail-card)]'>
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
                <div className='flex flex-col gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-detail-card)] px-2.5 py-2'>
                  <span className='text-caption text-[var(--text-muted)]'>Workflow input</span>
                  <WorkflowOutputSection output={workflowInput} />
                </div>
              )}

              {/* Workflow output */}
              {isWorkflowExecutionLog && workflowOutput && canViewTrace && (
                <div className='flex flex-col gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-detail-card)] px-2.5 py-2'>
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
                <FileCards files={log.files} run={finishedRunOf(log)} />
              )}

              {/* Cost Breakdown */}
              {hasCostInfo && costBreakdown && (
                <div className='divide-y divide-[var(--border)] overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface-detail-card)]'>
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
                        {formatCount(costBreakdown.tokens.input)} in ·{' '}
                        {formatCount(costBreakdown.tokens.output)} out
                      </span>
                    </div>
                  )}
                  <div className='px-3 py-2'>
                    <p className='text-caption text-[var(--text-muted)]'>
                      Total includes a {formatCost(BASE_EXECUTION_CHARGE)} base charge plus model
                      and tool usage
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
                message={getUserFacingErrorMessage(traceContent.error, "Couldn't load trace")}
                onRetry={traceContent.retry}
                isRetrying={traceContent.isRetrying}
              />
            ) : (
              <TraceView
                traceSpans={traceSpans ?? []}
                status={logStatus}
                runCostDollars={log.cost?.total}
              />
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
  onActiveTabChange?: (tab: LogDetailsTab) => void
  ref?: Ref<HTMLDivElement>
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
  onActiveTabChange,
  ref,
}: LogDetailsProps) {
  const { width, resize } = useDetailsPanelResize()

  /**
   * Escape closes the panel unless something above it (a menu, a dialog, a field's own Escape)
   * takes the key. The logs list owns the arrow keys, so the panel never moves the selection.
   */
  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || isOverlayOpen()) return
      onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onClose])

  return (
    <DetailsPanel
      ref={ref}
      open={isOpen}
      width={width}
      resize={{ ...resize, label: 'Resize log details panel' }}
      aria-label='Log details sidebar'
    >
      {log && (
        <div className='flex h-full flex-col px-3.5 pt-3'>
          <LogDetailsContent
            log={log}
            onRetryExecution={onRetryExecution}
            isRetryPending={isRetryPending}
            panelControls={
              <>
                <Tooltip.Root>
                  <Tooltip.Trigger asChild>
                    <Button
                      variant='ghost'
                      size='icon-sm'
                      onClick={() => hasPrev && onNavigatePrev?.()}
                      disabled={!hasPrev}
                      disabledReason='Already first'
                      aria-label='Previous log'
                    >
                      <ChevronUp className='size-3.5' />
                    </Button>
                  </Tooltip.Trigger>
                  <Tooltip.Content>
                    {hasPrev ? (
                      <Tooltip.Shortcut keys='↑'>Previous log</Tooltip.Shortcut>
                    ) : (
                      'Already first'
                    )}
                  </Tooltip.Content>
                </Tooltip.Root>
                <Tooltip.Root>
                  <Tooltip.Trigger asChild>
                    <Button
                      variant='ghost'
                      size='icon-sm'
                      onClick={() => hasNext && onNavigateNext?.()}
                      disabled={!hasNext}
                      disabledReason='Already last'
                      aria-label='Next log'
                    >
                      <ChevronDown className='size-3.5' />
                    </Button>
                  </Tooltip.Trigger>
                  <Tooltip.Content>
                    {hasNext ? (
                      <Tooltip.Shortcut keys='↓'>Next log</Tooltip.Shortcut>
                    ) : (
                      'Already last'
                    )}
                  </Tooltip.Content>
                </Tooltip.Root>
                <Tooltip.Root>
                  <Tooltip.Trigger asChild>
                    <Button variant='ghost' size='icon-sm' onClick={onClose} aria-label='Close'>
                      <X className='size-3.5' />
                    </Button>
                  </Tooltip.Trigger>
                  <Tooltip.Content>
                    <Tooltip.Shortcut keys='Esc'>Close</Tooltip.Shortcut>
                  </Tooltip.Content>
                </Tooltip.Root>
              </>
            }
            onActiveTabChange={onActiveTabChange}
          />
        </div>
      )}
    </DetailsPanel>
  )
})
