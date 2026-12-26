'use client'

import { Eye, PlayOutline, RefreshCw, Square } from '@sim/emcn/icons'
import { formatCount } from '@sim/utils/formatting'
import { ResourceSelectionActions } from '@/app/workspace/[workspaceId]/components/resource/components/selection-actions'
import { disabledBy } from '@/app/workspace/[workspaceId]/components/row-actions'

/** Stop's label wherever a table stops its running workflows: the selection bar and the cell menu. */
export function stopRunningLabel(runningCount: number): string {
  return runningCount === 1
    ? 'Stop running workflow'
    : `Stop ${formatCount(runningCount)} running workflows`
}

interface TableSelectionActionsProps {
  /** Number of (row × group) cells the run/stop buttons would target. Drives
   *  the bar's leading label ("N cells"). */
  selectedCellCount: number
  /** Total running/queued workflow cells in the selection. Drives Stop. */
  runningCount: number
  /** Whether the table has any workflow columns. The bar hides entirely when
   *  there are none — Run/Stop have nothing to act on. */
  hasWorkflowColumns: boolean
  /** Show the Play (incomplete-mode) button — true when any selected cell is
   *  empty / errored / cancelled. */
  showPlay: boolean
  /** Show the Refresh (all-mode) button — true when any selected cell is
   *  already completed. */
  showRefresh: boolean
  /** Smart run: fire workflows only on cells that are empty / errored /
   *  cancelled. Maps to server `runMode: 'incomplete'`. */
  onPlay: () => void
  /** Forceful re-run: fire workflows on every selected cell, including
   *  completed ones. Maps to server `runMode: 'all'`. */
  onRefresh: () => void
  /** Cancel running/queued cells in the selection. */
  onStopWorkflows: () => void
  /** When the user has highlighted exactly one workflow cell (or N adjacent
   *  cells in the same row + group), surface a "View execution" affordance
   *  alongside the run buttons. Omit when no single-execution view applies. */
  onViewExecution?: () => void
  /** Disables actions while a bulk mutation is in flight. */
  isLoading?: boolean
  /** Why the run commands can't run right now (editing paused); they stay, disabled with it. */
  runPausedReason?: string
}

/**
 * The run commands for highlighted workflow cells, in the control bar's selection group. Play /
 * Refresh visibility is data-driven: Play appears when there's anything empty/failed in the
 * selection; Refresh appears when there's anything already completed; both when it is mixed.
 */
export function TableSelectionActions({
  selectedCellCount,
  runningCount,
  hasWorkflowColumns,
  showPlay,
  showRefresh,
  onPlay,
  onRefresh,
  onStopWorkflows,
  onViewExecution,
  isLoading = false,
  runPausedReason,
}: TableSelectionActionsProps) {
  const paused = disabledBy(runPausedReason)
  const visible =
    hasWorkflowColumns &&
    selectedCellCount > 0 &&
    (showPlay || showRefresh || runningCount > 0 || Boolean(onViewExecution))
  const playLabel =
    selectedCellCount === 1
      ? 'Run cell'
      : `Run ${formatCount(selectedCellCount)} empty or failed cells`
  const refreshLabel =
    selectedCellCount === 1 ? 'Re-run cell' : `Re-run ${formatCount(selectedCellCount)} cells`

  return (
    <ResourceSelectionActions
      selectedCount={visible ? selectedCellCount : 0}
      isLoading={isLoading}
      actions={[
        ...(showPlay
          ? [{ id: 'run', icon: PlayOutline, label: playLabel, onSelect: onPlay, ...paused }]
          : []),
        ...(showRefresh
          ? [{ id: 'rerun', icon: RefreshCw, label: refreshLabel, onSelect: onRefresh, ...paused }]
          : []),
        ...(runningCount > 0
          ? [
              {
                id: 'stop',
                icon: Square,
                label: stopRunningLabel(runningCount),
                onSelect: onStopWorkflows,
                ...paused,
              },
            ]
          : []),
        ...(onViewExecution
          ? [{ id: 'view', icon: Eye, label: 'View execution', onSelect: onViewExecution }]
          : []),
      ]}
    />
  )
}
