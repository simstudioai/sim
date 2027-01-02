'use client'

import { createContext, type ReactNode, useContext, useLayoutEffect, useRef } from 'react'
import {
  BUSY_DISABLED_REASON,
  Chip,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  MenuActionItems,
  type MenuCommand,
  Tooltip,
} from '@sim/emcn'
import { formatCount } from '@sim/utils/formatting'
import { createPortal } from 'react-dom'
import { formatShortcut } from '@/lib/core/utils/platform'
import type { MoveOptionNode } from '@/app/workspace/[workspaceId]/components/folders'
import {
  deleteAction,
  downloadAction,
  moveToAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'

interface SelectionHost {
  /**
   * The live region `Resource.Options` keeps mounted for as long as it has a selection, so the
   * first count is announced: a region that mounts already holding text is often not read.
   */
  statusRegion: HTMLElement | null
  /** The group is leaving with focus inside it, so the bar moves focus somewhere that stays. */
  onFocusOrphaned: () => void
}

export const SelectionHostContext = createContext<SelectionHost | null>(null)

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
  /** The move menu appears with `onMove` and at least one of `moveOptions`, as in the row menu. */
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
 * A selection's commands, passed to `Resource.Options` as its `selection`. While rows are picked
 * they take the place of the page's `actions` in the control bar's end group; a bar with no
 * actions puts them in their own group left of the filters and sort. Files, Tables, Knowledge,
 * documents, chunks and table cells all present the same group.
 *
 * Actions mirror the row menu's order: the list's own actions, then Download, Move to, and
 * Delete last. Each is opt-in: a list that cannot perform one omits its handler, and a reader
 * omits the ones they lack permission for. Delete shows its key, which every list passing
 * `onDelete` binds through `useResourceRowSelection`.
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
  const host = useContext(SelectionHostContext)
  if (selectedCount === 0) return null

  const limit = maxSelectable !== undefined && selectedCount > maxSelectable ? maxSelectable : null
  const exceedsLimit = limit !== null
  const actionsDisabledReason =
    limit !== null
      ? `Select ${formatCount(limit)} or fewer`
      : isLoading
        ? BUSY_DISABLED_REASON
        : undefined
  const status =
    limit !== null
      ? `${formatCount(selectedCount)} selected · select ${formatCount(limit)} or fewer`
      : (label ?? `${formatCount(selectedCount)} selected`)
  const commands = [...(actions ?? []), onDownload && downloadAction(onDownload)]
  const move = moveToAction(moveOptions, onMove)
  const commandChip = (action: MenuCommand | false | undefined) => {
    if (!action) return null
    const disabled = Boolean(actionsDisabledReason) || action.disabled
    const disabledReason = actionsDisabledReason ?? action.disabledReason
    const chip = (
      <Chip
        key={action.id ?? action.label}
        leftIcon={action.icon}
        mobileIconOnly
        onClick={action.onSelect}
        disabled={disabled}
        disabledReason={disabledReason}
        destructiveHover={action.destructive}
      >
        {action.label}
      </Chip>
    )
    if (!action.shortcut) return chip
    return (
      <Tooltip.Root key={action.id ?? action.label}>
        <Tooltip.Trigger asChild>{chip}</Tooltip.Trigger>
        <Tooltip.Content>
          {disabled && disabledReason ? (
            disabledReason
          ) : (
            <Tooltip.Shortcut keys={action.shortcut}>{action.label}</Tooltip.Shortcut>
          )}
        </Tooltip.Content>
      </Tooltip.Root>
    )
  }

  return (
    <SelectionGroup onFocusOrphaned={host?.onFocusOrphaned}>
      {/* Read from the status region, so a screen reader doesn't read the count twice. */}
      <span
        aria-hidden='true'
        className={cn(
          'min-w-0 truncate px-2 text-sm tabular-nums',
          exceedsLimit ? 'text-[var(--text-error)]' : 'text-[var(--text-muted)]'
        )}
      >
        {status}
      </span>
      {host?.statusRegion && createPortal(status, host.statusRegion)}
      {commands.map(commandChip)}
      {move?.children && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Chip
              leftIcon={move.icon}
              mobileIconOnly
              disabled={Boolean(actionsDisabledReason)}
              disabledReason={actionsDisabledReason}
            >
              {move.label}
            </Chip>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='end' width='menu' className='max-h-80 overflow-y-auto'>
            <MenuActionItems actions={move.children} />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {commandChip(
        onDelete && {
          ...deleteAction(onDelete),
          shortcut: formatShortcut('Delete', { primary: false }),
        }
      )}
    </SelectionGroup>
  )
}

interface SelectionGroupProps {
  onFocusOrphaned?: () => void
  children: ReactNode
}

/**
 * The selection's group. It unmounts when the selection clears (Escape, a bulk delete), and its
 * layout cleanup runs while its box is still in the page, so it can tell the bar that focus was
 * inside it.
 */
function SelectionGroup({ onFocusOrphaned, children }: SelectionGroupProps) {
  const groupRef = useRef<HTMLDivElement>(null)
  const onFocusOrphanedRef = useRef(onFocusOrphaned)
  useLayoutEffect(() => {
    onFocusOrphanedRef.current = onFocusOrphaned
  })
  useLayoutEffect(() => {
    const group = groupRef.current
    return () => {
      if (group?.contains(document.activeElement)) onFocusOrphanedRef.current?.()
    }
  }, [])
  return (
    <div
      ref={groupRef}
      role='group'
      aria-label='Selection actions'
      className='flex min-w-0 items-center gap-1'
    >
      {children}
    </div>
  )
}
