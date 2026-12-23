'use client'

import { memo } from 'react'
import { PositionedMenu, Redo } from '@sim/emcn'
import { Square } from '@sim/emcn/icons'
import type { WorkflowLogSummary } from '@/lib/api/contracts/logs'
import { copyLinkAction, openAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { resolveLogWorkflowId } from '@/app/workspace/[workspaceId]/logs/utils'

interface LogRowContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  onClose: () => void
  log: WorkflowLogSummary | null
  onCopyLink: () => void
  onOpenWorkflow: () => void
  onCancelExecution: () => void
  onRetryExecution: () => void
  /** Whether the viewer's role can edit the workspace: Stop run and Run again need it. */
  canEdit: boolean
  /** Set while the connection pauses editing: Stop run and Run again stay, disabled with this reason. */
  editPausedReason?: string
  isCancelPending?: boolean
  cancelPendingExecutionId?: string
  isRetryPending?: boolean
}

/**
 * Context menu for log rows: actions on the right-clicked run. Page-wide filtering lives in
 * the filter bar.
 */
export const LogRowContextMenu = memo(function LogRowContextMenu({
  isOpen,
  position,
  onClose,
  log,
  onCopyLink,
  onOpenWorkflow,
  onCancelExecution,
  onRetryExecution,
  canEdit,
  editPausedReason,
  isCancelPending = false,
  cancelPendingExecutionId,
  isRetryPending = false,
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
  const showCancelAction = canEdit && hasExecutionId && hasWorkflow && (isCancellable || isStopping)
  const isRetryable =
    canEdit && log?.status === 'failed' && hasWorkflow && log?.trigger !== 'mothership'

  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      actions={() => [
        openAction(onOpenWorkflow, 'Open workflow', {
          disabled: !hasOpenableWorkflow,
          disabledReason: hasOpenableWorkflow ? undefined : 'This run has no workflow',
        }),
        copyLinkAction(onCopyLink, {
          disabled: !hasExecutionId,
          disabledReason: hasExecutionId ? undefined : 'This run has no link yet',
        }),
        isRetryable && {
          label: isRetryPending ? 'Starting…' : 'Run again',
          icon: Redo,
          disabled: Boolean(editPausedReason) || isRetryPending,
          disabledReason: editPausedReason,
          onSelect: onRetryExecution,
        },
        showCancelAction && {
          label: isStopping ? 'Stopping…' : 'Stop run',
          icon: Square,
          destructive: true,
          disabled: Boolean(editPausedReason) || isStopping,
          disabledReason: editPausedReason,
          onSelect: onCancelExecution,
        },
      ]}
    />
  )
})
