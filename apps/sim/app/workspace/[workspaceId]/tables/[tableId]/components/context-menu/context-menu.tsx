import { DropdownMenuItem, DropdownMenuSeparator, PositionedMenu } from '@sim/emcn'
import {
  ArrowDown,
  ArrowUp,
  Blimp,
  Duplicate,
  Eye,
  ListFilter,
  Pencil,
  PlayOutline,
  RefreshCw,
  Square,
  Trash,
} from '@sim/emcn/icons'
import { formatCount } from '@sim/utils/formatting'
import { LockedMenuRow } from '@/app/workspace/[workspaceId]/tables/[tableId]/components/locked-menu-row'
import type { ContextMenuState } from '../../types'

/**
 * Wider than the platform's one menu width. The row-scoped workflow labels name both
 * the action and the selected row count ("Run empty or failed cells on 2 rows"),
 * which does not fit it.
 */
const CONTENT_WIDTH_CLASS = 'w-auto min-w-60 max-w-[320px]'

interface ContextMenuProps {
  contextMenu: ContextMenuState
  onClose: () => void
  onEditCell: () => void
  onDelete: () => void
  onInsertAbove: () => void
  onInsertBelow: () => void
  onDuplicate: () => void
  onViewExecution?: () => void
  canViewExecution?: boolean
  canEditCell?: boolean
  /**
   * Narrows the table to rows whose cell in this column reads the same as the
   * one under the cursor. Omit when the cell cannot be expressed as a filter
   * (a structured value, or an operator its column type rejects).
   */
  onFilterByCellValue?: () => void
  selectedRowCount?: number
  /** Fires every workflow group on the row(s), skipping already-completed
   *  cells. Mirrors the action bar's Play. */
  onRunWorkflows?: () => void
  /** Re-runs every workflow group on the row(s), including already-completed
   *  cells. Mirrors the action bar's Refresh. */
  onRefreshWorkflows?: () => void
  /** Cancels every running/queued execution on the row(s) the context menu is acting on. */
  onStopWorkflows?: () => void
  /** Why the run commands can't run right now (editing paused); they stay, disabled with it. */
  runPausedReason?: string
  /** Total running/queued executions across the row(s) under the context menu. Drives the Stop label and visibility. */
  runningInSelectionCount?: number
  /** Whether the table has any workflow columns; gates the run-workflows item. */
  hasWorkflowColumns?: boolean
  /** True when the menu was opened on a workflow-output cell, so Run / Re-run
   *  act on that cell's group only (the cascade handles dependents). Switches
   *  the labels from row-wide ("all cells") to cell-scoped ("cell"). */
  workflowCellScoped?: boolean
  /**
   * Whether the viewer's role can change rows. A reader gets no Edit, Insert,
   * Duplicate or Delete rows at all, rather than disabled ones.
   */
  canEdit: boolean
  /** Why a table lock or a lost connection blocks Edit cell; omit when nothing does. */
  updateLockedReason?: string
  /**
   * Why a table lock or a lost connection blocks Insert and Duplicate (a one-shot
   * insert carrying the copied row's data, so it needs only the insert lock); omit
   * when nothing does.
   */
  insertLockedReason?: string
  /** Why a table lock or a lost connection blocks Delete; omit when nothing does. */
  deleteLockedReason?: string
  /** Adds the selected rows / cell range to Chat as a reference. Omit to hide. */
  onAddToChat?: () => void
  /**
   * True when the selection is a spreadsheet-style cell range rather than whole
   * rows, switching the label from row-scoped to cell-scoped. Mirrors
   * {@link ContextMenuProps.workflowCellScoped}.
   */
  addToChatCellScoped?: boolean
  /**
   * Rows the chip will reference. Differs from {@link ContextMenuProps.selectedRowCount}
   * because a gutter selection can extend past the loaded page and the chip
   * carries ids the server re-fetches, so the label must not promise fewer rows
   * than are actually sent. Defaults to `selectedRowCount`.
   */
  addToChatRowCount?: number
}

export function ContextMenu({
  contextMenu,
  onClose,
  onEditCell,
  onDelete,
  onInsertAbove,
  onInsertBelow,
  onDuplicate,
  onViewExecution,
  canViewExecution = false,
  canEditCell = true,
  onFilterByCellValue,
  selectedRowCount = 1,
  onRunWorkflows,
  onRefreshWorkflows,
  onStopWorkflows,
  runPausedReason,
  runningInSelectionCount = 0,
  hasWorkflowColumns = false,
  workflowCellScoped = false,
  canEdit,
  updateLockedReason,
  insertLockedReason,
  deleteLockedReason,
  onAddToChat,
  addToChatCellScoped = false,
  addToChatRowCount,
}: ContextMenuProps) {
  const count = formatCount(selectedRowCount)
  const deleteLabel = selectedRowCount > 1 ? `Delete ${count} rows` : 'Delete row'
  const runLabel = workflowCellScoped
    ? selectedRowCount > 1
      ? `Run cell on ${count} rows`
      : 'Run cell'
    : selectedRowCount > 1
      ? `Run empty or failed cells on ${count} rows`
      : 'Run empty or failed cells'
  const refreshLabel = workflowCellScoped
    ? selectedRowCount > 1
      ? `Re-run cell on ${count} rows`
      : 'Re-run cell'
    : selectedRowCount > 1
      ? `Re-run all cells on ${count} rows`
      : 'Re-run all cells'
  const stopLabel =
    runningInSelectionCount === 1
      ? 'Stop running workflow'
      : `Stop ${formatCount(runningInSelectionCount)} running workflows`
  const duplicateBlockedReason =
    insertLockedReason ?? (selectedRowCount > 1 ? 'Select one row to duplicate' : undefined)
  const addToChatRows = addToChatRowCount ?? selectedRowCount
  const addToChatLabel = addToChatCellScoped
    ? 'Add cell range to chat'
    : addToChatRows > 1
      ? `Add ${formatCount(addToChatRows)} rows to chat`
      : 'Add row to chat'

  /**
   * Whether anything renders above the sibling-creating inserts. Each term is the
   * exact render condition of its item, so the rule can never lead the menu.
   *
   * @see `.claude/rules/sim-list-ordering.md` — a rule marks a change in what the
   * action acts on.
   */
  const hasCellScopedActions =
    Boolean(onAddToChat) ||
    Boolean(canEdit && contextMenu.columnName && canEditCell) ||
    Boolean(onFilterByCellValue) ||
    Boolean(hasWorkflowColumns && onRunWorkflows) ||
    Boolean(hasWorkflowColumns && onRefreshWorkflows) ||
    Boolean(hasWorkflowColumns && onStopWorkflows && runningInSelectionCount > 0) ||
    Boolean(canViewExecution && onViewExecution)

  return (
    <PositionedMenu
      open={contextMenu.isOpen}
      position={contextMenu.position}
      onClose={onClose}
      className={CONTENT_WIDTH_CLASS}
    >
      {onAddToChat && (
        <DropdownMenuItem onSelect={onAddToChat}>
          <Blimp />
          {addToChatLabel}
        </DropdownMenuItem>
      )}
      {canEdit && contextMenu.columnName && canEditCell && (
        <LockedMenuRow reason={updateLockedReason}>
          <DropdownMenuItem disabled={Boolean(updateLockedReason)} onSelect={onEditCell}>
            <Pencil />
            Edit cell
          </DropdownMenuItem>
        </LockedMenuRow>
      )}
      {/* Cell-scoped like Edit cell above it, and a read action every viewer
            can take — deliberately not gated on `canEdit` or a lock. The grid only
            supplies the handler for a cell that has a filter to offer. */}
      {onFilterByCellValue && (
        <DropdownMenuItem onSelect={onFilterByCellValue}>
          <ListFilter />
          Filter by cell value
        </DropdownMenuItem>
      )}
      {/* Run, Re-run, Stop, then View execution — the order the action bar
            presents the same four, so the user reads one sequence in both.

            Not gated on the update lock: these write only workflow-output columns,
            which the update lock exempts, and Stop is a cancel rather than a
            write. Their handlers are already withheld without edit permission. */}
      {hasWorkflowColumns && onRunWorkflows && (
        <LockedMenuRow reason={runPausedReason}>
          <DropdownMenuItem disabled={Boolean(runPausedReason)} onSelect={onRunWorkflows}>
            <PlayOutline />
            {runLabel}
          </DropdownMenuItem>
        </LockedMenuRow>
      )}
      {hasWorkflowColumns && onRefreshWorkflows && (
        <LockedMenuRow reason={runPausedReason}>
          <DropdownMenuItem disabled={Boolean(runPausedReason)} onSelect={onRefreshWorkflows}>
            <RefreshCw />
            {refreshLabel}
          </DropdownMenuItem>
        </LockedMenuRow>
      )}
      {hasWorkflowColumns && onStopWorkflows && runningInSelectionCount > 0 && (
        <LockedMenuRow reason={runPausedReason}>
          <DropdownMenuItem disabled={Boolean(runPausedReason)} onSelect={onStopWorkflows}>
            <Square className='size-3.5 text-[var(--text-icon)]' />
            {stopLabel}
          </DropdownMenuItem>
        </LockedMenuRow>
      )}
      {canViewExecution && onViewExecution && (
        <DropdownMenuItem onSelect={onViewExecution}>
          <Eye />
          View execution
        </DropdownMenuItem>
      )}
      {/* Stops acting on the clicked cell/row and starts creating siblings. Every
            item above is conditional, so the rule is guarded on all of them. */}
      {canEdit && (
        <>
          {hasCellScopedActions && <DropdownMenuSeparator />}
          <LockedMenuRow reason={insertLockedReason}>
            <DropdownMenuItem disabled={Boolean(insertLockedReason)} onSelect={onInsertAbove}>
              <ArrowUp />
              Insert row above
            </DropdownMenuItem>
          </LockedMenuRow>
          <LockedMenuRow reason={insertLockedReason}>
            <DropdownMenuItem disabled={Boolean(insertLockedReason)} onSelect={onInsertBelow}>
              <ArrowDown />
              Insert row below
            </DropdownMenuItem>
          </LockedMenuRow>
          <LockedMenuRow reason={duplicateBlockedReason}>
            <DropdownMenuItem disabled={Boolean(duplicateBlockedReason)} onSelect={onDuplicate}>
              <Duplicate />
              Duplicate row
            </DropdownMenuItem>
          </LockedMenuRow>
          <DropdownMenuSeparator />
          <LockedMenuRow reason={deleteLockedReason}>
            <DropdownMenuItem
              variant='destructive'
              disabled={Boolean(deleteLockedReason)}
              onSelect={onDelete}
            >
              <Trash />
              {deleteLabel}
            </DropdownMenuItem>
          </LockedMenuRow>
        </>
      )}
    </PositionedMenu>
  )
}
