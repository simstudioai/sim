'use client'

import type { ComponentType, ReactNode } from 'react'
import {
  BulkActionButton,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  MenuActionItems,
  Trash,
} from '@sim/emcn'
import { Download, FolderInput } from '@sim/emcn/icons'
import type { MoveOptionNode } from '@/app/workspace/[workspaceId]/components/folders'
import { moveDestinationActions } from '@/app/workspace/[workspaceId]/components/folders'

interface BulkBarAction {
  id: string
  icon: ComponentType<{ className?: string }>
  /** Tooltip text and accessible name. */
  label: string
  onClick: () => void
  disabled?: boolean
  disabledReason?: string
}

interface ActionButtonProps {
  icon: ComponentType<{ className?: string }>
  label: string
  onClick: () => void
  disabled?: boolean
  disabledReason?: string
  destructiveHover?: boolean
}

function ActionButton({
  icon: Icon,
  label,
  onClick,
  disabled,
  disabledReason,
  destructiveHover,
}: ActionButtonProps) {
  return (
    <BulkActionButton
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      disabledReason={disabledReason}
      destructiveHover={destructiveHover}
    >
      <Icon className='size-4' />
    </BulkActionButton>
  )
}

export interface ResourceActionBarProps {
  /** The bar is mounted only while this is above zero; it animates in and out on the edges. */
  selectedCount: number
  /** Replaces the default `N selected` line, for a selection that names itself differently. */
  label?: ReactNode
  /** Actions particular to this list, shown before the shared Download, Move to and Delete. */
  actions?: BulkBarAction[]
  /** Omit on lists with nothing to download (tables, knowledge bases). */
  onDownload?: () => void
  /** Both `onMove` and `moveOptions` are required for the move menu to appear. */
  onMove?: (optionValue: string) => void
  moveOptions?: MoveOptionNode[]
  onDelete?: () => void
  /** Set while the connection pauses editing: Move to and Delete stay, disabled with this reason. */
  editPausedReason?: string
  /** Disables every action while a bulk mutation is in flight. */
  isLoading?: boolean
  /**
   * Largest selection the bulk endpoints accept. Past it the server rejects the whole request,
   * so the bar says so and disables the actions rather than letting the user confirm something
   * that cannot succeed.
   */
  maxSelectable?: number
  /**
   * Centres the bar in the nearest positioned ancestor instead of the viewport, for a list that
   * sits inside a panel (an embedded table).
   */
  contained?: boolean
  className?: string
}

/**
 * The one floating bulk-action bar for a selection, shared so Files, Tables, Knowledge,
 * documents, chunks and table cells present the same strip in the same place.
 *
 * Actions are ordered to mirror the row context menu — the list's own actions, then download,
 * move, and delete last. Each action is opt-in: a list that cannot perform one simply omits its
 * handler, and a reader omits the ones they lack permission for.
 *
 * The entrance is a CSS animation rather than framer-motion: this bar is reachable from every
 * list page, and an animation library on that path costs each of them ~40 modules of page
 * weight for one fade. The trade is that dismissal is instant — an exit animation needs presence
 * tracking, which is the part that pulls the library back in.
 */
export function ResourceActionBar({
  selectedCount,
  label,
  actions,
  onDownload,
  onMove,
  moveOptions,
  onDelete,
  editPausedReason,
  isLoading = false,
  maxSelectable,
  contained = false,
  className,
}: ResourceActionBarProps) {
  if (selectedCount === 0) return null

  const exceedsLimit = maxSelectable !== undefined && selectedCount > maxSelectable
  const actionsDisabled = isLoading || exceedsLimit
  const editDisabled = actionsDisabled || Boolean(editPausedReason)

  return (
    <div
      className={cn(
        contained ? 'absolute' : 'fixed',
        'bottom-[max(1.5rem,env(safe-area-inset-bottom))] left-1/2 z-[var(--z-dropdown)] max-w-[calc(100%_-_2rem)] -translate-x-1/2 md:max-w-none',
        'animate-in duration-200 ease-out fade-in-0 slide-in-from-bottom-2 motion-reduce:animate-none',
        className
      )}
    >
      <div className='flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5'>
        <span
          className={cn(
            'min-w-0 px-1 text-sm',
            exceedsLimit ? 'text-[var(--text-error)]' : 'text-[var(--text-muted)]'
          )}
        >
          {exceedsLimit
            ? `${selectedCount} selected · select ${maxSelectable} or fewer`
            : (label ?? `${selectedCount} selected`)}
        </span>
        <div className='flex shrink-0 items-center gap-1'>
          {actions?.map((action) => (
            <ActionButton
              key={action.id}
              icon={action.icon}
              label={action.label}
              onClick={action.onClick}
              disabled={actionsDisabled || action.disabled}
              disabledReason={action.disabledReason}
            />
          ))}
          {onDownload && (
            <ActionButton
              icon={Download}
              label='Download'
              onClick={onDownload}
              disabled={actionsDisabled}
            />
          )}
          {onMove && moveOptions && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <BulkActionButton
                  aria-label='Move to'
                  disabled={editDisabled}
                  disabledReason={editPausedReason}
                >
                  <FolderInput className='size-4' />
                </BulkActionButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side='top'
                align='center'
                width='menu'
                className='max-h-80 overflow-y-auto'
              >
                <MenuActionItems actions={() => moveDestinationActions(moveOptions, onMove)} />
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {onDelete && (
            <ActionButton
              icon={Trash}
              label='Delete'
              onClick={onDelete}
              disabled={editDisabled}
              disabledReason={editPausedReason}
              destructiveHover
            />
          )}
        </div>
      </div>
    </div>
  )
}
