'use client'

import type { ReactNode } from 'react'
import {
  Chip,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  MenuActionItems,
  type MenuCommand,
  Trash,
} from '@sim/emcn'
import { Download, FolderInput } from '@sim/emcn/icons'
import { formatCount } from '@sim/utils/formatting'
import type { MoveOptionNode } from '@/app/workspace/[workspaceId]/components/folders'
import { moveDestinationActions } from '@/app/workspace/[workspaceId]/components/folders'

interface ResourceSelectionActionsProps {
  /** The group renders only while this is above zero. */
  selectedCount: number
  /** Replaces the default `N selected` line, for a selection that names itself differently. */
  label?: ReactNode
  /**
   * Actions particular to this list, shown before the shared Download, Move to and Delete. Built
   * like row-menu commands, so a verb (`toggleEnabledAction`) reads the same in both places.
   */
  actions?: MenuCommand[]
  /** Omit on lists with nothing to download (tables, knowledge bases). */
  onDownload?: () => void
  /** Both `onMove` and `moveOptions` are required for the move menu to appear. */
  onMove?: (optionValue: string) => void
  moveOptions?: MoveOptionNode[]
  onDelete?: () => void
  /** Disables every action while a bulk mutation is in flight. */
  isLoading?: boolean
  /**
   * Largest selection the bulk endpoints accept. Past it the server rejects the whole request,
   * so the group says so and disables the actions rather than letting the user confirm something
   * that cannot succeed.
   */
  maxSelectable?: number
}

/**
 * A selection's commands, passed to `Resource.Options` as its `selection` so they stand in the
 * control bar's own group, left of the filters and sort, which never move as rows are picked.
 * Files, Tables, Knowledge, documents, chunks and table cells all present the same group.
 *
 * Actions mirror the row menu's order: the list's own actions, then Download, Move to, and
 * Delete last. Each is opt-in: a list that cannot perform one omits its handler, and a reader
 * omits the ones they lack permission for.
 */
export function ResourceSelectionActions({
  selectedCount,
  label,
  actions,
  onDownload,
  onMove,
  moveOptions,
  onDelete,
  isLoading = false,
  maxSelectable,
}: ResourceSelectionActionsProps) {
  if (selectedCount === 0) return null

  const limit = maxSelectable !== undefined && selectedCount > maxSelectable ? maxSelectable : null
  const exceedsLimit = limit !== null
  const actionsDisabled = isLoading || exceedsLimit

  return (
    <div role='group' aria-label='Selection actions' className='flex min-w-0 items-center gap-1'>
      <span
        role='status'
        className={cn(
          'min-w-0 truncate px-2 text-sm tabular-nums',
          exceedsLimit ? 'text-[var(--text-error)]' : 'text-[var(--text-muted)]'
        )}
      >
        {limit !== null
          ? `${formatCount(selectedCount)} selected · select ${formatCount(limit)} or fewer`
          : (label ?? `${formatCount(selectedCount)} selected`)}
      </span>
      {actions?.map((action) => (
        <Chip
          key={action.id ?? action.label}
          leftIcon={action.icon}
          mobileIconOnly
          onClick={action.onSelect}
          disabled={actionsDisabled || action.disabled}
          disabledReason={action.disabledReason}
        >
          {action.label}
        </Chip>
      ))}
      {onDownload && (
        <Chip leftIcon={Download} mobileIconOnly onClick={onDownload} disabled={actionsDisabled}>
          Download
        </Chip>
      )}
      {onMove && moveOptions && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Chip leftIcon={FolderInput} mobileIconOnly disabled={actionsDisabled}>
              Move to
            </Chip>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='end' width='menu' className='max-h-80 overflow-y-auto'>
            <MenuActionItems actions={() => moveDestinationActions(moveOptions, onMove)} />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {onDelete && (
        <Chip
          leftIcon={Trash}
          mobileIconOnly
          onClick={onDelete}
          disabled={actionsDisabled}
          destructiveHover
        >
          Delete
        </Chip>
      )}
    </div>
  )
}
