'use client'

import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  Badge,
  Button,
  Chip,
  ChipInput,
  ChipModalTabs,
  cn,
  Code,
  DetailsPanel,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Duplicate,
  Eye,
  handleKeyboardActivation,
  Loader,
  Redo,
  Search as SearchIcon,
  Tooltip,
  useCopyToClipboard,
} from '@sim/emcn'
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronUp,
  CircleAlert,
  Clipboard,
  Search,
  SquareArrowUpRight,
  Workflow,
  Wrench,
  X,
} from '@sim/emcn/icons'
import { formatDuration } from '@sim/utils/formatting'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { createPortal } from 'react-dom'
import type { WorkflowLogRow } from '@/lib/api/contracts/logs'
import { BASE_EXECUTION_CHARGE } from '@/lib/billing/constants'
import { apportionCredits, dollarsToCredits } from '@/lib/billing/credits/conversion'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { MothershipHandoffStorage } from '@/lib/core/utils/browser-storage'
import { filterHiddenOutputKeys } from '@/lib/logs/execution/trace-spans/trace-spans'
import { isTerminalWorkflowExecutionStatus, type TraceSpan } from '@/lib/logs/types'
import { sendMothershipMessage } from '@/lib/mothership/events'
/**
 * Deep imports on purpose: importing these back through the parent `logs/components`
 * barrel forms a parent->child cycle that would keep the barrel edge to the snapshot
 * alive and silently defeat the ExecutionSnapshot lazy split below.
 */
import {
  SnapshotBoundary,
  SnapshotLoadFailure,
  SnapshotModalFallback,
} from '@/app/workspace/[workspaceId]/logs/components/log-details/components/execution-snapshot/snapshot-boundary'
import { FileCards } from '@/app/workspace/[workspaceId]/logs/components/log-details/components/file-download'
import { TraceView } from '@/app/workspace/[workspaceId]/logs/components/log-details/components/trace-view'
import { useLogDetailsResize } from '@/app/workspace/[workspaceId]/logs/hooks'
import {
  logDetailsTabParam,
  logDetailsTabUrlKeys,
} from '@/app/workspace/[workspaceId]/logs/search-params'
import {
  formatDate,
  getDisplayStatus,
  getLogWorkflowLabel,
  resolveLogWorkflowId,
  StatusBadge,
  TriggerBadge,
  workflowEditorPath,
} from '@/app/workspace/[workspaceId]/logs/utils'
import { useLogTraceSpans } from '@/hooks/queries/logs'
import { useCodeViewerFeatures } from '@/hooks/use-code-viewer'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { formatCost } from '@/providers/utils'
import { useLogDetailsUIStore } from '@/stores/logs/store'
import { MAX_LOG_DETAILS_WIDTH_RATIO, MIN_LOG_DETAILS_WIDTH } from '@/stores/logs/utils'
import type { ChatContext } from '@/stores/panel'

/**
 * Lazy per the code-splitting rule in `sim-imports.md`: the snapshot renders the workflow
 * preview canvas, whose graph is ~7.6 MB of source. Rendering is gated on the detail's
 * open state, so the chunk is fetched on first use, never during SSR or hydration.
 */
const ExecutionSnapshot = lazy(() =>
  import('@/app/workspace/[workspaceId]/logs/components/log-details/components/execution-snapshot/execution-snapshot').then(
    (m) => ({ default: m.ExecutionSnapshot })
  )
)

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
    const { copied, copy } = useCopyToClipboard({ resetMs: 1500 })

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
            className='max-h-[300px] min-h-0 max-w-full rounded-md border-0 bg-[var(--surface-4)]! [word-break:break-all] dark:bg-[var(--surface-3)]!'
            wrapText
            searchQuery={isSearchActive ? searchQuery : undefined}
            currentMatchIndex={currentMatchIndex}
            onMatchCountChange={handleMatchCountChange}
          />
          {/* Glass action buttons overlay */}
          {!isSearchActive && (
            <div className='absolute top-[7px] right-[6px] z-10 flex gap-1'>
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <Button
                    aria-label={copied ? 'Copied' : 'Copy'}
                    type='button'
                    variant='default'
                    onClick={(e) => {
                      e.stopPropagation()
                      handleCopy()
                    }}
                    className='size-[20px] cursor-pointer border-[var(--border-1)] bg-transparent p-0 backdrop-blur-xs hover-hover:bg-[var(--surface-3)]'
                  >
                    {copied ? (
                      <Check className='size-[10px] text-[var(--text-success)]' />
                    ) : (
                      <Clipboard className='size-[10px]' />
                    )}
                  </Button>
                </Tooltip.Trigger>
                <Tooltip.Content side='top'>{copied ? 'Copied' : 'Copy'}</Tooltip.Content>
              </Tooltip.Root>
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <Button
                    aria-label='Search'
                    type='button'
                    variant='default'
                    onClick={(e) => {
                      e.stopPropagation()
                      activateSearch()
                    }}
                    className='size-[20px] cursor-pointer border-[var(--border-1)] bg-transparent p-0 backdrop-blur-xs hover-hover:bg-[var(--surface-3)]'
                  >
                    <Search className='size-[10px]' />
                  </Button>
                </Tooltip.Trigger>
                <Tooltip.Content side='top'>Search</Tooltip.Content>
              </Tooltip.Root>
            </div>
          )}
        </div>

        {/* Search Overlay */}
        {isSearchActive && (
          <div
            role='presentation'
            className='absolute top-0 right-0 z-30 flex h-[34px] items-center gap-1.5 rounded-sm border border-[var(--border)] bg-[var(--surface-1)] px-1.5 shadow-xs'
            onClick={(e) => e.stopPropagation()}
          >
            <ChipInput
              ref={searchInputRef}
              type='text'
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder='Search...'
              className='mr-0.5 w-[94px]'
            />
            <span
              className={cn(
                'min-w-[45px] text-center text-xs',
                matchCount > 0 ? 'text-[var(--text-secondary)]' : 'text-[var(--text-tertiary)]'
              )}
            >
              {matchCount > 0 ? `${currentMatchIndex + 1}/${matchCount}` : '0/0'}
            </span>
            <Button
              variant='ghost'
              iconPadding='sm'
              onClick={goToPreviousMatch}
              disabled={matchCount === 0}
              aria-label='Previous match'
            >
              <ArrowUp className='size-[12px]' />
            </Button>
            <Button
              variant='ghost'
              iconPadding='sm'
              onClick={goToNextMatch}
              disabled={matchCount === 0}
              aria-label='Next match'
            >
              <ArrowDown className='size-[12px]' />
            </Button>
            <Button
              variant='ghost'
              iconPadding='sm'
              onClick={closeSearch}
              aria-label='Close search'
            >
              <X className='size-[12px]' />
            </Button>
          </div>
        )}

        {/* Context Menu - rendered in portal to avoid transform/overflow clipping */}
        {typeof document !== 'undefined' &&
          createPortal(
            <DropdownMenu
              open={isContextMenuOpen}
              onOpenChange={() => setIsContextMenuOpen(false)}
              modal={false}
            >
              <DropdownMenuTrigger asChild>
                <div
                  style={{
                    position: 'fixed',
                    left: `${contextMenuPosition.x}px`,
                    top: `${contextMenuPosition.y}px`,
                    width: '1px',
                    height: '1px',
                    pointerEvents: 'none',
                  }}
                  tabIndex={-1}
                  aria-hidden
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align='start'
                side='bottom'
                sideOffset={4}
                onCloseAutoFocus={(e) => e.preventDefault()}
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
              </DropdownMenuContent>
            </DropdownMenu>,
            document.body
          )}
      </div>
    )
  },
  (prev, next) => prev.output === next.output
)

export type LogDetailsTab = 'overview' | 'trace'

interface LogDetailsContentProps {
  log: WorkflowLogRow
  onActiveTabChange?: (tab: LogDetailsTab) => void
  /**
   * Controls the run snapshot's open state, for a parent that reads the log in full while the
   * snapshot shows it. Without these the content keeps its own state.
   */
  isExecutionSnapshotOpen?: boolean
  onExecutionSnapshotOpenChange?: (open: boolean) => void
}

export function LogDetailsContent({
  log,
  onActiveTabChange,
  isExecutionSnapshotOpen: controlledSnapshotOpen,
  onExecutionSnapshotOpenChange,
}: LogDetailsContentProps) {
  const [localSnapshotOpen, setLocalSnapshotOpen] = useState(false)
  const isExecutionSnapshotOpen = controlledSnapshotOpen ?? localSnapshotOpen
  const setIsExecutionSnapshotOpen = onExecutionSnapshotOpenChange ?? setLocalSnapshotOpen
  const [activeTab, setActiveTab] = useQueryState(logDetailsTabParam.key, {
    ...logDetailsTabParam.parser,
    ...logDetailsTabUrlKeys,
  })
  const { copied: copiedRunId, copy: copyRunId } = useCopyToClipboard({ resetMs: 1500 })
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
  const showWorkflowState =
    isWorkflowExecutionLog && !!log.executionId && log.trigger !== 'mothership' && canViewTrace

  const showTraceTab = canViewTrace && isLikelyExecution

  const resolvedTab: LogDetailsTab = activeTab === 'trace' && !showTraceTab ? 'overview' : activeTab

  const traceContent = useLogTraceSpans(
    log,
    workspaceId,
    resolvedTab === 'trace' || isExecutionSnapshotOpen
  )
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
            ? 'Base Run'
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

  const formattedTimestamp = formatDate(log.createdAt)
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

  return (
    <>
      <div className='mt-4 flex min-h-0 flex-1 flex-col'>
        <ChipModalTabs
          tabs={[
            { value: 'overview', label: 'Overview' },
            ...(showTraceTab ? [{ value: 'trace', label: 'Trace' }] : []),
          ]}
          value={resolvedTab}
          onChange={(v) => setActiveTab(v as LogDetailsTab)}
        />

        {/* Overview Tab */}
        {resolvedTab === 'overview' && (
          <div ref={scrollAreaRef} className='mt-4 min-h-0 flex-1 overflow-y-auto'>
            <div className='flex flex-col gap-2.5 pb-4'>
              {/* Timestamp + Workflow header */}
              <div className='grid grid-cols-2 gap-x-3 pb-0.5'>
                <div className='flex min-w-0 flex-col gap-0.5'>
                  <span className='text-caption text-[var(--text-tertiary)]'>Timestamp</span>
                  <span className='text-sm text-[var(--text-secondary)] tabular-nums'>
                    {formattedTimestamp
                      ? `${formattedTimestamp.compactDate} ${formattedTimestamp.compactTime}`
                      : '—'}
                  </span>
                </div>
                <div className='flex min-w-0 flex-col gap-0.5'>
                  <span className='text-caption text-[var(--text-tertiary)]'>
                    {log.trigger === 'mothership' ? 'Job' : 'Workflow'}
                  </span>
                  {openableWorkflowId ? (
                    <Link
                      href={workflowEditorPath(workspaceId, openableWorkflowId)}
                      target='_blank'
                      rel='noopener noreferrer'
                      prefetch={false}
                      className='group -mx-1.5 -my-0.5 flex w-fit max-w-[calc(100%+0.75rem)] min-w-0 items-center gap-1.5 rounded-[5px] px-1.5 py-0.5 transition-colors focus-visible:bg-[var(--surface-active)] focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--text-muted)_30%,transparent)] focus-visible:outline-hidden hover-hover:bg-[var(--surface-active)]'
                    >
                      <span className='inline-grid size-[14px] shrink-0 place-items-center'>
                        <Workflow className='col-start-1 row-start-1 size-[14px] text-[var(--text-icon)] opacity-100 blur-none transition-[opacity,filter,transform] duration-200 ease-in-out group-hover:scale-[0.25] group-hover:opacity-0 group-hover:blur-[2px] group-focus-visible:scale-[0.25] group-focus-visible:opacity-0 group-focus-visible:blur-[2px] motion-reduce:transition-none' />
                        <SquareArrowUpRight className='col-start-1 row-start-1 size-[14px] scale-[0.25] text-[var(--text-icon)] opacity-0 blur-[2px] transition-[opacity,filter,transform] duration-200 ease-in-out group-hover:scale-100 group-hover:opacity-100 group-hover:blur-none group-focus-visible:scale-100 group-focus-visible:opacity-100 group-focus-visible:blur-none motion-reduce:transition-none' />
                      </span>
                      <span className='min-w-0 truncate text-sm text-[var(--text-secondary)] transition-colors group-hover:text-[var(--text-primary)] group-focus-visible:text-[var(--text-primary)]'>
                        {workflowLabel}
                      </span>
                      <span className='sr-only'>(opens in a new tab)</span>
                    </Link>
                  ) : (
                    <div className='flex min-w-0 items-center gap-1.5'>
                      <Workflow className='size-[14px] shrink-0 text-[var(--text-icon)]' />
                      <span className='min-w-0 truncate text-sm text-[var(--text-secondary)]'>
                        {workflowLabel}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Details Section */}
              <div className='divide-y divide-[var(--border)] overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface-2)] dark:bg-transparent'>
                {/* Run ID — click to copy */}
                {log.executionId && (
                  <div
                    role='button'
                    tabIndex={0}
                    aria-label='Copy run ID'
                    className='flex h-10 min-w-0 cursor-pointer items-center justify-between gap-4 px-3 transition-colors hover-hover:bg-[var(--surface-active)]'
                    onClick={() => copyRunId(log.executionId!)}
                    onKeyDown={(event) =>
                      handleKeyboardActivation(event, () => copyRunId(log.executionId!))
                    }
                  >
                    <span className='shrink-0 text-caption text-[var(--text-tertiary)]'>
                      Run ID
                    </span>
                    <span className='min-w-0 truncate text-caption text-[var(--text-secondary)] tabular-nums'>
                      {copiedRunId ? 'Copied!' : log.executionId}
                    </span>
                  </div>
                )}

                {/* Level */}
                <div className='flex h-10 items-center justify-between px-3'>
                  <span className='text-caption text-[var(--text-tertiary)]'>Level</span>
                  <StatusBadge status={logStatus} />
                </div>

                {/* Trigger */}
                <div className='flex h-10 items-center justify-between px-3'>
                  <span className='text-caption text-[var(--text-tertiary)]'>Trigger</span>
                  {log.trigger ? (
                    <TriggerBadge trigger={log.trigger} />
                  ) : (
                    <span className='text-caption text-[var(--text-secondary)]'>None</span>
                  )}
                </div>

                {/* Duration */}
                <div className='flex h-10 items-center justify-between px-3'>
                  <span className='text-caption text-[var(--text-tertiary)]'>Duration</span>
                  <span className='text-caption text-[var(--text-secondary)] tabular-nums'>
                    {formatDuration(log.duration, { precision: 2 }) || '—'}
                  </span>
                </div>

                {/* Version */}
                {log.deploymentVersion && (
                  <div className='flex h-10 items-center gap-2 px-3'>
                    <span className='shrink-0 text-caption text-[var(--text-tertiary)]'>
                      Version
                    </span>
                    <div className='flex w-0 flex-1 justify-end'>
                      <Badge variant='green' size='sm' className='max-w-full truncate'>
                        {log.deploymentVersionName || `v${log.deploymentVersion}`}
                      </Badge>
                    </div>
                  </div>
                )}

                {/* Snapshot */}
                {showWorkflowState && (
                  <div className='flex h-10 items-center justify-between px-3'>
                    <span className='text-caption text-[var(--text-tertiary)]'>Snapshot</span>
                    <Chip leftIcon={Eye} onClick={() => setIsExecutionSnapshotOpen(true)}>
                      View snapshot
                    </Chip>
                  </div>
                )}

                {/* Troubleshoot */}
                {canTroubleshoot && (
                  <div className='flex h-10 items-center justify-between px-3'>
                    <span className='text-caption text-[var(--text-tertiary)]'>Troubleshoot</span>
                    <Chip leftIcon={Wrench} onClick={handleTroubleshoot}>
                      Troubleshoot in Chat
                    </Chip>
                  </div>
                )}
              </div>

              {/* Workflow Input */}
              {isWorkflowExecutionLog && workflowInput && canViewTrace && (
                <div className='flex flex-col gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2 dark:bg-transparent'>
                  <span className='text-caption text-[var(--text-tertiary)]'>Workflow Input</span>
                  <WorkflowOutputSection output={workflowInput} />
                </div>
              )}

              {/* Workflow Output */}
              {isWorkflowExecutionLog && workflowOutput && canViewTrace && (
                <div className='flex flex-col gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2 dark:bg-transparent'>
                  <span
                    className={cn(
                      'text-caption',
                      workflowOutput.error
                        ? 'text-[var(--text-error)]'
                        : 'text-[var(--text-tertiary)]'
                    )}
                  >
                    Workflow Output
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
                      <span className='min-w-0 truncate text-caption text-[var(--text-tertiary)]'>
                        {row.label}
                      </span>
                      <span className='shrink-0 text-caption text-[var(--text-secondary)] tabular-nums'>
                        {creditLabel(row.credits, row.dollars)}
                      </span>
                    </div>
                  ))}
                  <div className='flex h-10 items-center justify-between px-3'>
                    <span className='text-caption text-[var(--text-secondary)]'>Total</span>
                    <span className='text-caption text-[var(--text-primary)] tabular-nums'>
                      {creditLabel(costBreakdown.totalCredits, costBreakdown.totalDollars)}
                    </span>
                  </div>
                  {(costBreakdown.tokens.input > 0 || costBreakdown.tokens.output > 0) && (
                    <div className='flex h-10 items-center justify-between px-3'>
                      <span className='text-caption text-[var(--text-tertiary)]'>Tokens</span>
                      <span className='text-caption text-[var(--text-secondary)] tabular-nums'>
                        {costBreakdown.tokens.input} in · {costBreakdown.tokens.output} out
                      </span>
                    </div>
                  )}
                  <div className='px-3 py-2'>
                    <p className='text-xs text-[var(--text-tertiary)]'>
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
              <div className='flex h-full items-center justify-center gap-2 px-4 text-[var(--text-tertiary)]'>
                <Loader className='size-[14px]' animate />
                <span className='text-sm'>Loading trace...</span>
              </div>
            ) : traceContent.status === 'error' ? (
              <div className='flex h-full flex-col items-center justify-center gap-2 px-4 text-center'>
                <div className='flex items-center gap-2 text-[var(--text-error)]'>
                  <CircleAlert className='size-[14px]' />
                  <span className='text-sm'>Failed to load trace</span>
                </div>
                <Chip variant='border' onClick={traceContent.retry}>
                  Retry
                </Chip>
              </div>
            ) : traceSpans?.length ? (
              <TraceView traceSpans={traceSpans} runCostDollars={log.cost?.total} />
            ) : (
              <div className='flex h-full items-center justify-center px-4 text-center'>
                <span className='text-sm text-[var(--text-tertiary)]'>No trace for this run</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Frozen Canvas Modal */}
      {log.executionId && (
        <SnapshotBoundary
          key={`${log.executionId}:${isExecutionSnapshotOpen ? 'open' : 'closed'}`}
          isOpen={isExecutionSnapshotOpen}
          onLoadError={() => setIsExecutionSnapshotOpen(false)}
        >
          <Suspense
            fallback={
              <SnapshotModalFallback
                isOpen={isExecutionSnapshotOpen}
                onClose={() => setIsExecutionSnapshotOpen(false)}
              />
            }
          >
            {isExecutionSnapshotOpen && traceContent.status === 'loading' ? (
              <SnapshotModalFallback isOpen onClose={() => setIsExecutionSnapshotOpen(false)} />
            ) : isExecutionSnapshotOpen && traceContent.status === 'error' ? (
              <SnapshotLoadFailure error={traceContent.error} />
            ) : (
              <ExecutionSnapshot
                executionId={log.executionId}
                traceSpans={traceSpans}
                isModal
                isOpen={isExecutionSnapshotOpen}
                onClose={() => setIsExecutionSnapshotOpen(false)}
              />
            )}
          </Suspense>
        </SnapshotBoundary>
      )}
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
  onRetryExecution?: () => void
  isRetryPending?: boolean
  onActiveTabChange?: (tab: LogDetailsTab) => void
  isExecutionSnapshotOpen?: boolean
  onExecutionSnapshotOpenChange?: (open: boolean) => void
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
  isExecutionSnapshotOpen,
  onExecutionSnapshotOpenChange,
}: LogDetailsProps) {
  const activeTabRef = useRef<LogDetailsTab>('overview')

  const handleActiveTabChange = useCallback(
    (tab: LogDetailsTab) => {
      activeTabRef.current = tab
      onActiveTabChange?.(tab)
    },
    [onActiveTabChange]
  )

  const panelWidth = useLogDetailsUIStore((state) => state.panelWidth)
  const { handleMouseDown } = useLogDetailsResize()

  const maxVw = `${MAX_LOG_DETAILS_WIDTH_RATIO * 100}vw`
  const effectiveWidth = `clamp(min(${MIN_LOG_DETAILS_WIDTH}px, ${maxVw}), ${panelWidth}px, ${maxVw})`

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
      width={effectiveWidth}
      onResizeStart={handleMouseDown}
      resizeLabel='Resize log details panel'
      aria-label='Log details sidebar'
    >
      {log && (
        <div className='flex h-full flex-col px-3.5 pt-3'>
          {/* Header */}
          <div className='flex items-center justify-between'>
            <h2 className='text-sm text-[var(--text-primary)]'>Log details</h2>
            <div className='flex items-center gap-[1px]'>
              {log.status === 'failed' &&
                (log.workflow?.id || log.workflowId) &&
                log.trigger !== 'mothership' && (
                  <Tooltip.Root>
                    <Tooltip.Trigger asChild>
                      <Button
                        variant='ghost'
                        iconPadding='sm'
                        onClick={() => onRetryExecution?.()}
                        disabled={isRetryPending}
                        aria-label='Retry execution'
                      >
                        <Redo className='size-[14px]' />
                      </Button>
                    </Tooltip.Trigger>
                    <Tooltip.Content side='bottom'>Retry</Tooltip.Content>
                  </Tooltip.Root>
                )}
              <Button
                variant='ghost'
                iconPadding='sm'
                onClick={() => hasPrev && onNavigatePrev?.()}
                disabled={!hasPrev}
                aria-label='Previous log'
              >
                <ChevronUp className='size-[14px]' />
              </Button>
              <Button
                variant='ghost'
                iconPadding='sm'
                onClick={() => hasNext && onNavigateNext?.()}
                disabled={!hasNext}
                aria-label='Next log'
              >
                <ChevronUp className='size-[14px] rotate-180' />
              </Button>
              <Button variant='ghost' iconPadding='sm' onClick={onClose} aria-label='Close'>
                <X className='size-[14px]' />
              </Button>
            </div>
          </div>

          <LogDetailsContent
            log={log}
            onActiveTabChange={handleActiveTabChange}
            isExecutionSnapshotOpen={isExecutionSnapshotOpen}
            onExecutionSnapshotOpenChange={onExecutionSnapshotOpenChange}
          />
        </div>
      )}
    </DetailsPanel>
  )
})
