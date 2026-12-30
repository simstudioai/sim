'use client'

import type { RefObject } from 'react'
import { PositionedMenu } from '@sim/emcn'
import {
  BubbleChatClose,
  BubbleChatPreview,
  Clipboard,
  Layout,
  Library,
  Lock,
  Plus,
  Redo,
  Search,
  SelectAll,
  TypeJson,
  Undo,
  Unlock,
} from '@sim/emcn/icons'
import { formatShortcut } from '@/lib/core/utils/platform'

/**
 * Props for CanvasMenu component
 */
export interface CanvasMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  menuRef: RefObject<HTMLDivElement | null>
  onClose: () => void
  onUndo: () => void
  onRedo: () => void
  onPaste: () => void
  onAddBlock: () => void
  onAutoLayout: () => void
  onFitToView: () => void
  onOpenLogs: () => void
  onOpenSearchReplace: () => void
  onToggleVariables: () => void
  onToggleChat: () => void
  onToggleWorkflowLock?: () => void
  isVariablesOpen?: boolean
  isChatOpen?: boolean
  hasClipboard?: boolean
  /** Whether the viewer's role can edit the workflow; without it the edit rows are left out. */
  canEdit?: boolean
  canAdmin?: boolean
  /** Why the edit rows are paused while the workflow connection is down; they stay, disabled with it. */
  pausedReason?: string
  /** Whether the viewer's role can run the workflow (and so use the test chat), even while it is locked. */
  canRun?: boolean
  canUndo?: boolean
  canRedo?: boolean
  /** From `getAutoLayoutBlockedReason`: why Auto layout is disabled, if it is. */
  autoLayoutBlockedReason?: string
  /** Whether all blocks in the workflow are locked */
  allBlocksLocked?: boolean
  /** Whether the workflow has any blocks */
  hasBlocks?: boolean
}

/**
 * Context menu for workflow canvas.
 * Displays canvas-level actions when right-clicking empty space.
 */
export function CanvasMenu({
  isOpen,
  position,
  menuRef,
  onClose,
  onUndo,
  onRedo,
  onPaste,
  onAddBlock,
  onAutoLayout,
  onFitToView,
  onOpenLogs,
  onOpenSearchReplace,
  onToggleVariables,
  onToggleChat,
  onToggleWorkflowLock,
  isVariablesOpen = false,
  isChatOpen = false,
  hasClipboard = false,
  canEdit = false,
  canAdmin = false,
  pausedReason,
  canRun = false,
  canUndo = false,
  canRedo = false,
  autoLayoutBlockedReason,
  allBlocksLocked = false,
  hasBlocks = false,
}: CanvasMenuProps) {
  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      ref={menuRef}
      actions={() => [
        canEdit && {
          label: 'Undo',
          icon: Undo,
          shortcut: formatShortcut('Z'),
          disabled: !canUndo || Boolean(pausedReason),
          disabledReason: pausedReason ?? 'Nothing to undo',
          onSelect: onUndo,
        },
        canEdit && {
          label: 'Redo',
          icon: Redo,
          shortcut: formatShortcut('Z', { shift: true }),
          disabled: !canRedo || Boolean(pausedReason),
          disabledReason: pausedReason ?? 'Nothing to redo',
          onSelect: onRedo,
        },
        canEdit && {
          label: 'Paste',
          icon: Clipboard,
          shortcut: formatShortcut('V'),
          disabled: !hasClipboard || Boolean(pausedReason),
          disabledReason: pausedReason ?? 'Copy a block first',
          onSelect: onPaste,
        },
        canEdit && {
          label: 'Add block',
          icon: Plus,
          shortcut: formatShortcut('K'),
          separatorBefore: true,
          disabled: Boolean(pausedReason),
          disabledReason: pausedReason,
          onSelect: onAddBlock,
        },
        canEdit && {
          label: 'Auto layout',
          icon: Layout,
          shortcut: formatShortcut('L', { shift: true, primary: false }),
          disabled: Boolean(autoLayoutBlockedReason),
          disabledReason: autoLayoutBlockedReason,
          onSelect: onAutoLayout,
        },
        canAdmin &&
          onToggleWorkflowLock && {
            id: 'lock',
            label: allBlocksLocked ? 'Unlock workflow' : 'Lock workflow',
            icon: allBlocksLocked ? Unlock : Lock,
            disabled: !hasBlocks || Boolean(pausedReason),
            disabledReason: pausedReason ?? 'Add a block first',
            onSelect: onToggleWorkflowLock,
          },
        {
          label: 'Fit to view',
          icon: SelectAll,
          shortcut: formatShortcut('F', { shift: true }),
          onSelect: onFitToView,
        },
        {
          label: 'Search and replace',
          icon: Search,
          shortcut: formatShortcut('F'),
          separatorBefore: true,
          onSelect: onOpenSearchReplace,
        },
        {
          label: 'Open logs',
          icon: Library,
          shortcut: formatShortcut('L'),
          onSelect: onOpenLogs,
        },
        {
          id: 'variables',
          label: isVariablesOpen ? 'Close variables' : 'Open variables',
          icon: TypeJson,
          onSelect: onToggleVariables,
        },
        canRun && {
          id: 'test-chat',
          label: isChatOpen ? 'Close test chat' : 'Open test chat',
          icon: isChatOpen ? BubbleChatClose : BubbleChatPreview,
          onSelect: onToggleChat,
        },
      ]}
    />
  )
}
