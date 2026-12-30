'use client'

import { useRef } from 'react'
import { PositionedMenu } from '@sim/emcn'
import { CircleCheck, FolderPlus, Mail, Plus } from '@sim/emcn/icons'
import type { MoveOptionNode } from '@/app/workspace/[workspaceId]/components/folders/move-options'
import {
  copyIdAction,
  deleteAction,
  duplicateAction,
  exportAction,
  lockAction,
  moveToAction,
  openInNewTabAction,
  pinAction,
  renameAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'

interface ContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  menuRef: React.RefObject<HTMLDivElement | null>
  onClose: () => void
  onOpenInNewTab?: () => void
  onCopyId?: () => void
  onMarkAsRead?: () => void
  onMarkAsUnread?: () => void
  onTogglePin?: () => void
  onRename?: () => void
  /**
   * Ref to the rename input rendered by the "Rename" action, if any. Radix's
   * FocusScope defers its close-time focus teardown to a `setTimeout(0)`, which
   * can run after the rename input's own mount-time `focus()`/`select()` and
   * clobber the selection (the "rename deselects the text" bug). Focusing from
   * `onCloseAutoFocus` runs synchronously inside that same deferred teardown, so
   * it always wins the race regardless of scheduler timing. Only applied when
   * this specific close was caused by selecting "Rename" (see
   * `justSelectedRenameRef`) — an unrelated action closing the menu while an
   * earlier rename is still live must not steal focus back into it.
   */
  renameInputRef?: React.RefObject<HTMLInputElement | null>
  onCreate?: () => void
  onCreateFolder?: () => void
  onDuplicate?: () => void
  onExport?: () => void
  onDelete?: () => void
  /** Files the selection under another folder; the value is a folder id or the root sentinel. */
  onMove?: (optionValue: string) => void
  moveOptions?: MoveOptionNode[]
  disableMove?: boolean
  showOpenInNewTab?: boolean
  showMarkAsRead?: boolean
  showMarkAsUnread?: boolean
  showPin?: boolean
  isPinned?: boolean
  showRename?: boolean
  showCreate?: boolean
  showCreateFolder?: boolean
  showDuplicate?: boolean
  showExport?: boolean
  disableExport?: boolean
  /** Why Export is disabled, when the selection has nothing to export. */
  exportDisabledReason?: string
  disableRename?: boolean
  disableDuplicate?: boolean
  /** Why Duplicate is disabled: a locked folder, or nothing to duplicate. */
  duplicateDisabledReason?: string
  disableDelete?: boolean
  /** Why Delete is disabled when the item isn't locked (a lock gives its own reason). */
  deleteDisabledReason?: string
  disableCreate?: boolean
  disableCreateFolder?: boolean
  onToggleLock?: () => void
  showLock?: boolean
  /** Locked through a parent folder, so it can't be unlocked here. */
  lockedByFolder?: boolean
  isLocked?: boolean
  showDelete?: boolean
  selectedCount?: number
}

/**
 * Context menu component for workflow, folder, and workspace items.
 * Uses DropdownMenu for accessible, hover-expandable submenus.
 *
 * A non-modal Radix menu dismisses itself whenever focus lands outside it, and this
 * menu is routinely opened on top of another Radix menu — the collapsed sidebar's
 * chat flyout. Radix menu rows call `focus()` on `pointermove` and a menu refocuses
 * its own content when the pointer leaves a row, so the first mouse movement after a
 * right-click inside the flyout pulled focus back into the flyout and closed this
 * menu before the cursor could reach it. `onFocusOutside` therefore ignores focus
 * that lands in a surrounding menu; focus leaving to anything else (tabbing away)
 * still dismisses, as do pointer-down outside, Escape, and selecting an item.
 */
export function ContextMenu({
  isOpen,
  position,
  menuRef,
  onClose,
  onOpenInNewTab,
  onCopyId,
  onMarkAsRead,
  onMarkAsUnread,
  onTogglePin,
  onRename,
  renameInputRef,
  onCreate,
  onCreateFolder,
  onDuplicate,
  onExport,
  onDelete,
  onMove,
  moveOptions,
  disableMove = false,
  showOpenInNewTab = false,
  showMarkAsRead = false,
  showMarkAsUnread = false,
  showPin = false,
  isPinned = false,
  showRename = true,
  showCreate = false,
  showCreateFolder = false,
  showDuplicate = true,
  showExport = false,
  disableExport = false,
  exportDisabledReason,
  disableRename = false,
  disableDuplicate = false,
  duplicateDisabledReason,
  disableDelete = false,
  deleteDisabledReason,
  disableCreate = false,
  disableCreateFolder = false,
  onToggleLock,
  showLock = false,
  lockedByFolder = false,
  isLocked = false,
  showDelete = true,
  selectedCount = 1,
}: ContextMenuProps) {
  /**
   * Only the "Rename" item should trigger the `onCloseAutoFocus` refocus below —
   * an unrelated action (Delete, Duplicate, ...) closing this menu while a rename
   * from an earlier interaction is still live must not steal focus back into it.
   */
  const justSelectedRenameRef = useRef(false)
  const hasCreateRows = Boolean((showCreate && onCreate) || (showCreateFolder && onCreateFolder))
  /** A folder's lock can only be lifted on that folder, so it names the folder instead of "Unlock". */
  const lockedReason = (verb: string) =>
    lockedByFolder ? 'Locked by its folder' : isLocked ? `Unlock to ${verb}` : undefined

  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      ref={menuRef}
      className='max-h-[var(--radix-dropdown-menu-content-available-height,400px)]'
      inert={!isOpen}
      onFocusOutside={(e) => {
        const target = e.target
        if (target instanceof Element && target.closest('[role="menu"]')) {
          e.preventDefault()
        }
      }}
      onCloseAutoFocus={(e) => {
        e.preventDefault()
        const shouldFocusRenameInput = justSelectedRenameRef.current
        justSelectedRenameRef.current = false
        const input = shouldFocusRenameInput ? renameInputRef?.current : null
        if (input) {
          input.focus()
          input.select()
        }
      }}
      actions={() => [
        showCreate &&
          onCreate && {
            label: 'New workflow',
            icon: Plus,
            disabled: disableCreate,
            disabledReason: disableCreate ? lockedReason('add workflows') : undefined,
            onSelect: onCreate,
          },
        showCreateFolder &&
          onCreateFolder && {
            label: 'New folder',
            icon: FolderPlus,
            disabled: disableCreateFolder,
            disabledReason: disableCreateFolder ? lockedReason('add folders') : undefined,
            onSelect: onCreateFolder,
          },
        showPin && onTogglePin && pinAction(onTogglePin, isPinned),
        showOpenInNewTab && onOpenInNewTab && openInNewTabAction(onOpenInNewTab),
        showMarkAsRead &&
          onMarkAsRead && {
            label: 'Mark as read',
            icon: CircleCheck,
            onSelect: onMarkAsRead,
          },
        showMarkAsUnread &&
          onMarkAsUnread && {
            label: 'Mark as unread',
            icon: Mail,
            onSelect: onMarkAsUnread,
          },
        // Copy ID leads the record rows whenever the New rows show: both need one folder selected.
        onCopyId && { ...copyIdAction(onCopyId), separatorBefore: hasCreateRows },
        showExport &&
          onExport &&
          exportAction(onExport, {
            count: selectedCount,
            disabled: disableExport,
            disabledReason: exportDisabledReason,
          }),
        showDuplicate &&
          onDuplicate &&
          duplicateAction(onDuplicate, {
            count: selectedCount,
            disabled: disableDuplicate,
            disabledReason: duplicateDisabledReason,
          }),
        showRename &&
          onRename &&
          renameAction(
            () => {
              justSelectedRenameRef.current = true
              onRename()
            },
            {
              disabled: disableRename,
              disabledReason: lockedReason('rename'),
            }
          ),
        moveToAction(moveOptions, onMove, {
          count: selectedCount,
          disabled: disableMove,
          disabledReason: disableMove ? lockedReason('move') : undefined,
        }),
        showLock &&
          onToggleLock &&
          lockAction(onToggleLock, isLocked, {
            disabled: lockedByFolder,
            disabledReason: lockedByFolder ? 'Locked by its folder' : undefined,
          }),
        showDelete &&
          onDelete &&
          deleteAction(onDelete, {
            count: selectedCount,
            disabled: disableDelete,
            disabledReason: disableDelete
              ? (lockedReason('delete') ?? deleteDisabledReason)
              : undefined,
          }),
      ]}
    />
  )
}
