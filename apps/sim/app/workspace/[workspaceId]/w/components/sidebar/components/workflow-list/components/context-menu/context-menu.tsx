'use client'

import { useRef } from 'react'
import { PositionedMenu } from '@sim/emcn'
import { CircleCheck, FolderPlus, ImageUp, LogOut, Mail, Plus } from '@sim/emcn/icons'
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
  disableMarkAsRead?: boolean
  disableMarkAsUnread?: boolean
  disableRename?: boolean
  disableDuplicate?: boolean
  /** Why Duplicate is disabled, when a locked folder is the reason. */
  duplicateLockReason?: string
  disableDelete?: boolean
  disableCreate?: boolean
  disableCreateFolder?: boolean
  onLeave?: () => void
  showLeave?: boolean
  disableLeave?: boolean
  onToggleLock?: () => void
  showLock?: boolean
  disableLock?: boolean
  isLocked?: boolean
  showDelete?: boolean
  onUploadLogo?: () => void
  showUploadLogo?: boolean
  disableUploadLogo?: boolean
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
  disableMarkAsRead = false,
  disableMarkAsUnread = false,
  disableRename = false,
  disableDuplicate = false,
  duplicateLockReason,
  disableDelete = false,
  disableCreate = false,
  disableCreateFolder = false,
  onLeave,
  showLeave = false,
  disableLeave = false,
  onToggleLock,
  showLock = false,
  disableLock = false,
  isLocked = false,
  showDelete = true,
  onUploadLogo,
  showUploadLogo = false,
  disableUploadLogo = false,
  selectedCount = 1,
}: ContextMenuProps) {
  /**
   * Only the "Rename" item should trigger the `onCloseAutoFocus` refocus below —
   * an unrelated action (Delete, Duplicate, ...) closing this menu while a rename
   * from an earlier interaction is still live must not steal focus back into it.
   */
  const justSelectedRenameRef = useRef(false)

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
        showPin && onTogglePin && pinAction(onTogglePin, isPinned),
        showOpenInNewTab && onOpenInNewTab && openInNewTabAction(onOpenInNewTab),
        showMarkAsRead &&
          onMarkAsRead && {
            label: 'Mark as read',
            icon: CircleCheck,
            disabled: disableMarkAsRead,
            onSelect: onMarkAsRead,
          },
        showMarkAsUnread &&
          onMarkAsUnread && {
            label: 'Mark as unread',
            icon: Mail,
            disabled: disableMarkAsUnread,
            onSelect: onMarkAsUnread,
          },
        onCopyId && copyIdAction(onCopyId),
        showExport &&
          onExport &&
          exportAction(onExport, { count: selectedCount, disabled: disableExport }),
        showDuplicate &&
          onDuplicate &&
          duplicateAction(onDuplicate, {
            count: selectedCount,
            disabled: disableDuplicate,
            disabledReason: duplicateLockReason,
          }),
        showRename &&
          onRename &&
          renameAction(
            () => {
              justSelectedRenameRef.current = true
              onRename()
            },
            { disabled: disableRename, disabledReason: isLocked ? 'Unlock to rename' : undefined }
          ),
        showUploadLogo &&
          onUploadLogo && {
            label: 'Upload logo',
            icon: ImageUp,
            disabled: disableUploadLogo,
            onSelect: onUploadLogo,
          },
        moveToAction(moveOptions, onMove, {
          count: selectedCount,
          disabled: disableMove,
          disabledReason: disableMove && isLocked ? 'Unlock to move' : undefined,
        }),
        showLock &&
          onToggleLock &&
          lockAction(onToggleLock, isLocked, {
            disabled: disableLock,
            disabledReason: 'Locked by its folder',
          }),
        showCreate &&
          onCreate && {
            label: 'New workflow',
            icon: Plus,
            disabled: disableCreate,
            onSelect: onCreate,
            separatorBefore: true,
          },
        showCreateFolder &&
          onCreateFolder && {
            label: 'New folder',
            icon: FolderPlus,
            separatorBefore: !(showCreate && onCreate),
            disabled: disableCreateFolder,
            onSelect: onCreateFolder,
          },
        showLeave &&
          onLeave && {
            label: 'Leave',
            icon: LogOut,
            destructive: true,
            disabled: disableLeave,
            onSelect: onLeave,
          },
        showDelete &&
          onDelete &&
          deleteAction(onDelete, {
            count: selectedCount,
            disabled: disableDelete,
            disabledReason: !disableDelete
              ? undefined
              : isLocked
                ? 'Unlock to delete'
                : 'A workspace keeps at least one workflow',
          }),
      ]}
    />
  )
}
