'use client'

import type { RefObject } from 'react'
import { PositionedMenu } from '@sim/emcn'
import {
  ArrowUpRight,
  Ban,
  Circle,
  Clipboard,
  Duplicate,
  ImageUp,
  Lock,
  LogOut,
  Pencil,
  PlayOutline,
  Scissors,
  SkipForward,
  Trash,
  Unlock,
} from '@sim/emcn/icons'
import { formatShortcut } from '@/lib/core/utils/platform'
import { TriggerUtils } from '@/lib/workflows/triggers/triggers'

const LOCKED_REASON = 'Unlock the block to edit it'

/**
 * Block information for context menu actions
 */
export interface BlockInfo {
  id: string
  type: string
  enabled: boolean
  parentId?: string
  parentType?: string
  locked?: boolean
  isParentLocked?: boolean
  isParentDisabled?: boolean
}

/**
 * Props for BlockMenu component
 */
export interface BlockMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  menuRef: RefObject<HTMLDivElement | null>
  onClose: () => void
  selectedBlocks: BlockInfo[]
  onCopy: () => void
  onCut: () => void
  onPaste: () => void
  onDuplicate: () => void
  onDelete: () => void
  onToggleEnabled: () => void
  onRemoveFromSubflow: () => void
  onOpenEditor: () => void
  onRename: () => void
  /** Prompts for an image and appends it to the note. Note blocks only. */
  onAddImage: () => void
  onRunFromBlock?: () => void
  onRunUntilBlock?: () => void
  hasClipboard?: boolean
  showRemoveFromSubflow?: boolean
  /** Whether the viewer's role can run the workflow, even while it is locked; without it the run rows are left out. */
  canRun?: boolean
  /** Whether run from block is available (has snapshot, was executed, not inside subflow) */
  canRunFromBlock?: boolean
  /** Why Run from block is unavailable, when it is. */
  runFromBlockReason?: string
  /** Whether a selected block, or its container, is locked: the edit rows show, disabled. */
  disableEdit?: boolean
  /** Whether the viewer's role can edit the workflow; without it the edit rows are left out. */
  userCanEdit?: boolean
  /** Why the edit and run rows are paused while the connection is down; they stay, disabled with it. */
  pausedReason?: string
  isExecuting?: boolean
  /** Whether the selected block is a trigger (has no incoming edges) */
  isPositionalTrigger?: boolean
  /** Callback to toggle locked state of selected blocks */
  onToggleLocked?: () => void
  /** Whether the user has admin permissions */
  canAdmin?: boolean
}

/**
 * Context menu for workflow block(s).
 * Displays block-specific actions in a popover at right-click position.
 * Supports multi-selection - actions apply to all selected blocks.
 */
export function BlockMenu({
  isOpen,
  position,
  menuRef,
  onClose,
  selectedBlocks,
  onCopy,
  onCut,
  onPaste,
  onDuplicate,
  onDelete,
  onToggleEnabled,
  onRemoveFromSubflow,
  onOpenEditor,
  onRename,
  onAddImage,
  onRunFromBlock,
  onRunUntilBlock,
  hasClipboard = false,
  showRemoveFromSubflow = false,
  canRun = false,
  canRunFromBlock = false,
  runFromBlockReason,
  disableEdit = false,
  userCanEdit = true,
  pausedReason,
  isExecuting = false,
  isPositionalTrigger = false,
  onToggleLocked,
  canAdmin = false,
}: BlockMenuProps) {
  const isSingleBlock = selectedBlocks.length === 1

  const allEnabled = selectedBlocks.every((b) => b.enabled)
  const allDisabled = selectedBlocks.every((b) => !b.enabled)
  const allLocked = selectedBlocks.every((b) => b.locked)
  const allUnlocked = selectedBlocks.every((b) => !b.locked)
  // Can't unlock blocks that have locked parents
  const hasBlockWithLockedParent = selectedBlocks.some((b) => b.locked && b.isParentLocked)
  // Can't enable blocks that have disabled parents
  const hasBlockWithDisabledParent = selectedBlocks.some((b) => !b.enabled && b.isParentDisabled)

  const hasSingletonBlock = selectedBlocks.some(
    (b) =>
      TriggerUtils.requiresSingleInstance(b.type) || TriggerUtils.isSingleInstanceBlockType(b.type)
  )
  // A block is a trigger if it's explicitly a trigger type OR has no incoming edges (positional trigger)
  const hasTriggerBlock =
    selectedBlocks.some((b) => TriggerUtils.isTriggerBlock(b)) || isPositionalTrigger
  const allNoteBlocks = selectedBlocks.every((b) => b.type === 'note')
  const isSubflow =
    isSingleBlock && (selectedBlocks[0]?.type === 'loop' || selectedBlocks[0]?.type === 'parallel')
  const isInsideSubflow =
    isSingleBlock &&
    (selectedBlocks[0]?.parentType === 'loop' || selectedBlocks[0]?.parentType === 'parallel')

  const canRemoveFromSubflow = showRemoveFromSubflow && !hasTriggerBlock

  const toggleEnabledLabel = allEnabled ? 'Disable' : allDisabled ? 'Enable' : 'Toggle enabled'
  const toggleLockedLabel = allLocked ? 'Unlock' : allUnlocked ? 'Lock' : 'Toggle lock'
  const showRunActions = canRun && isSingleBlock && !allNoteBlocks && !isInsideSubflow

  const editState = {
    disabled: disableEdit || Boolean(pausedReason),
    disabledReason: pausedReason ?? LOCKED_REASON,
  }

  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      ref={menuRef}
      actions={() => [
        { label: 'Copy', icon: Duplicate, shortcut: formatShortcut('C'), onSelect: onCopy },
        userCanEdit && {
          label: 'Cut',
          icon: Scissors,
          shortcut: formatShortcut('X'),
          ...editState,
          onSelect: onCut,
        },
        userCanEdit && {
          label: 'Paste',
          icon: Clipboard,
          shortcut: formatShortcut('V'),
          disabled: !hasClipboard || Boolean(pausedReason),
          disabledReason: pausedReason,
          onSelect: onPaste,
        },
        userCanEdit &&
          !hasSingletonBlock && {
            label: 'Duplicate',
            icon: Duplicate,
            ...editState,
            onSelect: onDuplicate,
          },
        userCanEdit &&
          !allNoteBlocks && {
            label: toggleEnabledLabel,
            icon: allEnabled ? Ban : Circle,
            disabled: disableEdit || hasBlockWithDisabledParent || Boolean(pausedReason),
            disabledReason:
              pausedReason ?? (hasBlockWithDisabledParent ? 'Parent is disabled' : LOCKED_REASON),
            separatorBefore: true,
            onSelect: onToggleEnabled,
          },
        userCanEdit &&
          canRemoveFromSubflow && {
            label: 'Remove from subflow',
            icon: LogOut,
            ...editState,
            separatorBefore: allNoteBlocks,
            onSelect: onRemoveFromSubflow,
          },
        canAdmin &&
          onToggleLocked && {
            label: toggleLockedLabel,
            icon: allLocked ? Unlock : Lock,
            disabled: hasBlockWithLockedParent || Boolean(pausedReason),
            disabledReason:
              pausedReason ?? (hasBlockWithLockedParent ? 'Parent is locked' : undefined),
            separatorBefore: !userCanEdit || (allNoteBlocks && !canRemoveFromSubflow),
            onSelect: onToggleLocked,
          },
        userCanEdit &&
          isSingleBlock &&
          !isSubflow && {
            label: 'Rename',
            icon: Pencil,
            ...editState,
            separatorBefore: true,
            onSelect: onRename,
          },
        userCanEdit &&
          isSingleBlock &&
          allNoteBlocks && {
            label: 'Add image',
            icon: ImageUp,
            ...editState,
            onSelect: onAddImage,
          },
        // Not for a note: the panel editor renders nothing for one and clears it again.
        isSingleBlock &&
          !allNoteBlocks && {
            label: 'Open editor',
            icon: ArrowUpRight,
            separatorBefore: isSubflow || !userCanEdit,
            onSelect: onOpenEditor,
          },
        showRunActions && {
          label: 'Run from block',
          icon: PlayOutline,
          disabled: !canRunFromBlock || isExecuting || Boolean(pausedReason),
          disabledReason:
            pausedReason ?? (isExecuting ? 'Workflow is running' : runFromBlockReason),
          separatorBefore: true,
          onSelect: () => onRunFromBlock?.(),
        },
        showRunActions &&
          !hasTriggerBlock && {
            label: 'Run until block',
            icon: SkipForward,
            disabled: isExecuting || Boolean(pausedReason),
            disabledReason: pausedReason ?? 'Workflow is running',
            onSelect: () => onRunUntilBlock?.(),
          },
        userCanEdit && {
          label: 'Delete',
          icon: Trash,
          shortcut: formatShortcut('Delete', { primary: false }),
          destructive: true,
          ...editState,
          onSelect: onDelete,
        },
      ]}
    />
  )
}
