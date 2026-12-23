'use client'

import { Eye, PlayOutline, RefreshCw, Square } from '@sim/emcn/icons'
import { formatCount } from '@sim/utils/formatting'
import { ResourceActionBar } from '@/app/workspace/[workspaceId]/components/resource/components/action-bar'

interface TableActionBarProps {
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
  /** Additional className for the floating wrapper — used to lift the bar
   *  above bottom-anchored UI like a pagination row. */
  className?: string
}

/**
 * Floating action bar shown at the bottom of the table when one or more
 * workflow cells are highlighted. Play / Refresh visibility is data-driven:
 * Play appears when there's anything empty/failed in the selection; Refresh
 * appears when there's anything already completed; both when the selection is
 * mixed.
 *
 * The shared selection bar, `contained` inside the table's container (not the
 * viewport) so it scopes to the table's bounds — important for embedded mode,
 * where the table sits inside a panel and a viewport bar would land centered on
 * the whole viewport instead of the panel.
 */
export function TableActionBar({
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
  className,
}: TableActionBarProps) {
  const paused = { disabled: Boolean(runPausedReason), disabledReason: runPausedReason }
  const visible =
    hasWorkflowColumns &&
    selectedCellCount > 0 &&
    (showPlay || showRefresh || runningCount > 0 || Boolean(onViewExecution))
  const stopLabel =
    runningCount === 1
      ? 'Stop running workflow'
      : `Stop ${formatCount(runningCount)} running workflows`
  const playLabel =
    selectedCellCount === 1
      ? 'Run cell'
      : `Run ${formatCount(selectedCellCount)} empty or failed cells`
  const refreshLabel =
    selectedCellCount === 1 ? 'Re-run cell' : `Re-run ${formatCount(selectedCellCount)} cells`

  return (
    <ResourceActionBar
      contained
      className={className}
      selectedCount={visible ? selectedCellCount : 0}
      isLoading={isLoading}
      label={
        selectedCellCount === 1
          ? 'Selected 1 workflow cell'
          : `Selected ${formatCount(selectedCellCount)} workflow cells`
      }
      actions={[
        ...(showPlay
          ? [{ id: 'run', icon: PlayOutline, label: playLabel, onClick: onPlay, ...paused }]
          : []),
        ...(showRefresh
          ? [{ id: 'rerun', icon: RefreshCw, label: refreshLabel, onClick: onRefresh, ...paused }]
          : []),
        ...(runningCount > 0
          ? [{ id: 'stop', icon: Square, label: stopLabel, onClick: onStopWorkflows, ...paused }]
          : []),
        ...(onViewExecution
          ? [{ id: 'view', icon: Eye, label: 'View execution', onClick: onViewExecution }]
          : []),
      ]}
    />
  )
}
