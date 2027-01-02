'use client'

import { memo } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Duplicate,
  Eye,
  Link,
  ListFilter,
  Redo,
  SquareArrowUpRight,
  Trash,
  X,
} from '@sim/emcn'
import type { WorkflowLogSummary } from '@/lib/api/contracts/logs'
import { resolveLogWorkflowId } from '@/app/workspace/[workspaceId]/logs/utils'

interface LogRowContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  onClose: () => void
  log: WorkflowLogSummary | null
  onCopyExecutionId: () => void
  onCopyLink: () => void
  onOpenWorkflow: () => void
  onOpenPreview: () => void
  onToggleWorkflowFilter: () => void
  onClearAllFilters: () => void
  onCancelExecution: () => void
  onRetryExecution: () => void
  canCancelExecution: boolean
  isCancelPending?: boolean
  cancelPendingExecutionId?: string
  isRetryPending?: boolean
  isFilteredByThisWorkflow: boolean
  hasActiveFilters: boolean
  /** Omitted for anyone who may not purge logs. */
  onPurge?: () => void
  /** How many logs the purge acts on: the whole selection when this row is part of one. */
  purgeCount: number
}

/**
 * Context menu for log rows.
 * Provides quick actions for copying data, navigation, and filtering.
 */
export const LogRowContextMenu = memo(function LogRowContextMenu({
  isOpen,
  position,
  onClose,
  log,
  onCopyExecutionId,
  onCopyLink,
  onOpenWorkflow,
  onOpenPreview,
  onToggleWorkflowFilter,
  onClearAllFilters,
  onCancelExecution,
  onRetryExecution,
  canCancelExecution,
  isCancelPending = false,
  cancelPendingExecutionId,
  isRetryPending = false,
  isFilteredByThisWorkflow,
  hasActiveFilters,
  onPurge,
  purgeCount,
}: LogRowContextMenuProps) {
  const hasExecutionId = Boolean(log?.executionId)
  const hasWorkflow = Boolean(log?.workflow?.id || log?.workflowId)
  /**
   * "Open Workflow" needs a navigable target, which is stricter than
   * `hasWorkflow`: Sim agent jobs have no workflow of their own. Cancel/retry
   * keep using `hasWorkflow` so their gating is unchanged.
   */
  const hasOpenableWorkflow = Boolean(log && resolveLogWorkflowId(log))
  const isCancellable =
    (log?.status === 'running' || log?.status === 'pending') && hasExecutionId && hasWorkflow
  const isStopping =
    log?.status === 'cancelling' ||
    (isCancelPending && cancelPendingExecutionId === log?.executionId)
  const showCancelAction =
    canCancelExecution && hasExecutionId && hasWorkflow && (isCancellable || isStopping)
  const isRetryable = log?.status === 'failed' && hasWorkflow && log?.trigger !== 'mothership'

  return (
    <DropdownMenu open={isOpen} onOpenChange={(open) => !open && onClose()} modal={false}>
      <DropdownMenuTrigger asChild>
        <div
          style={{
            position: 'fixed',
            left: `${position.x}px`,
            top: `${position.y}px`,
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
        {isRetryable && (
          <DropdownMenuItem onSelect={onRetryExecution} disabled={isRetryPending}>
            <Redo />
            {isRetryPending ? 'Retrying...' : 'Retry'}
          </DropdownMenuItem>
        )}
        {showCancelAction && (
          <DropdownMenuItem onSelect={onCancelExecution} disabled={isStopping}>
            <X />
            {isStopping ? 'Stopping...' : 'Cancel run'}
          </DropdownMenuItem>
        )}
        {(isRetryable || showCancelAction) && <DropdownMenuSeparator />}
        <DropdownMenuItem disabled={!hasExecutionId} onSelect={onCopyExecutionId}>
          <Duplicate />
          Copy run ID
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!hasExecutionId} onSelect={onCopyLink}>
          <Link />
          Copy link
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!hasOpenableWorkflow} onSelect={onOpenWorkflow}>
          <SquareArrowUpRight />
          Open workflow
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!hasExecutionId} onSelect={onOpenPreview}>
          <Eye />
          Open snapshot
        </DropdownMenuItem>
        {/* Stops acting on this run and starts acting on the page's filters. */}
        {(!isFilteredByThisWorkflow || hasActiveFilters) && <DropdownMenuSeparator />}
        {!isFilteredByThisWorkflow && (
          <DropdownMenuItem disabled={!hasWorkflow} onSelect={onToggleWorkflowFilter}>
            <ListFilter />
            Filter by workflow
          </DropdownMenuItem>
        )}
        {hasActiveFilters && (
          <DropdownMenuItem onSelect={onClearAllFilters}>
            <X />
            Clear filters
          </DropdownMenuItem>
        )}
        {onPurge && hasExecutionId && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onPurge}>
              <Trash />
              {purgeCount > 1 ? `Purge ${purgeCount} logs` : 'Purge log'}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
})
