'use client'

import type { RefObject } from 'react'
import { PositionedMenu } from '@sim/emcn'
import {
  BubbleChatClose,
  BubbleChatPreview,
  Clipboard,
  Expand,
  Layout,
  Library,
  Lock,
  Plus,
  Redo,
  Search,
  Undo,
  Unlock,
} from '@sim/emcn/icons'
import { VariableIcon } from '@/components/icons'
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
  /** Why the edit rows are paused while the connection is down; they stay, disabled with it. */
  editPausedReason?: string
  /** Whether the viewer's role can run the workflow (and so use the test chat), even while it is locked. */
  canRun?: boolean
  /** Why opening the test chat is paused while the connection is down. */
  runPausedReason?: string
  canUndo?: boolean
  canRedo?: boolean
  /** Whether the workflow has locked blocks (disables auto-layout) */
  hasLockedBlocks?: boolean
  /** Whether the workflow is running (disables auto-layout) */
  isExecuting?: boolean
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
  editPausedReason,
  canRun = false,
  runPausedReason,
  canUndo = false,
  canRedo = false,
  hasLockedBlocks = false,
  isExecuting = false,
  allBlocksLocked = false,
  hasBlocks = false,
}: CanvasMenuProps) {
  const run = (action: () => void) => () => {
    action()
    onClose()
  }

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
          disabled: !canUndo || Boolean(editPausedReason),
          disabledReason: editPausedReason,
          onSelect: run(onUndo),
        },
        canEdit && {
          label: 'Redo',
          icon: Redo,
          shortcut: formatShortcut('Z', { shift: true }),
          disabled: !canRedo || Boolean(editPausedReason),
          disabledReason: editPausedReason,
          onSelect: run(onRedo),
        },
        canEdit && {
          label: 'Paste',
          icon: Clipboard,
          shortcut: formatShortcut('V'),
          disabled: !hasClipboard || Boolean(editPausedReason),
          disabledReason: editPausedReason,
          onSelect: run(onPaste),
        },
        canEdit && {
          label: 'Add block',
          icon: Plus,
          shortcut: formatShortcut('K'),
          separatorBefore: true,
          disabled: Boolean(editPausedReason),
          disabledReason: editPausedReason,
          onSelect: run(onAddBlock),
        },
        canEdit && {
          label: 'Auto layout',
          icon: Layout,
          shortcut: formatShortcut('L', { shift: true, primary: false }),
          disabled: hasLockedBlocks || isExecuting || Boolean(editPausedReason),
          disabledReason:
            editPausedReason ??
            (hasLockedBlocks ? 'Unlock blocks to use auto layout' : 'Workflow is running'),
          onSelect: run(onAutoLayout),
        },
        canAdmin &&
          onToggleWorkflowLock && {
            label: allBlocksLocked ? 'Unlock workflow' : 'Lock workflow',
            icon: allBlocksLocked ? Unlock : Lock,
            disabled: !hasBlocks || Boolean(editPausedReason),
            disabledReason: editPausedReason,
            onSelect: run(onToggleWorkflowLock),
          },
        {
          label: 'Fit to view',
          icon: Expand,
          shortcut: formatShortcut('F', { shift: true }),
          onSelect: run(onFitToView),
        },
        {
          label: 'Search and replace',
          icon: Search,
          shortcut: formatShortcut('F'),
          separatorBefore: true,
          onSelect: run(onOpenSearchReplace),
        },
        {
          label: 'Open logs',
          icon: Library,
          shortcut: formatShortcut('L'),
          onSelect: run(onOpenLogs),
        },
        {
          label: isVariablesOpen ? 'Close variables' : 'Open variables',
          icon: VariableIcon,
          onSelect: run(onToggleVariables),
        },
        canRun && {
          label: isChatOpen ? 'Close test chat' : 'Open test chat',
          icon: isChatOpen ? BubbleChatClose : BubbleChatPreview,
          disabled: !isChatOpen && Boolean(runPausedReason),
          disabledReason: isChatOpen ? undefined : runPausedReason,
          onSelect: run(onToggleChat),
        },
      ]}
    />
  )
}
