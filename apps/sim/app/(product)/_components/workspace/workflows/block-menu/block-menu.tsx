'use client'

import { ContextMenu, type MenuAction } from '@sim/emcn/menu'
import { type BlockInfo, TriggerUtils } from '@/app/(product)/_lib/data/workflows'

/**
 * Props for BlockMenu component
 */
interface BlockMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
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
  /** Whether run from block is available (has snapshot, was executed, not inside subflow) */
  canRunFromBlock?: boolean
  /** Why run from block is unavailable, shown on the disabled row */
  runFromBlockDisabledReason?: string
  /** Why the viewer cannot run the workflow at all; absent when they can */
  runDeniedReason?: string
  /** Whether to disable edit actions (user can't edit OR blocks are locked) */
  disableEdit?: boolean
  /** Whether the user has edit permission (ignoring locked state) */
  userCanEdit?: boolean
  isExecuting?: boolean
  /** Whether the selected block is a trigger (has no incoming edges) */
  isPositionalTrigger?: boolean
  /** Callback to toggle locked state of selected blocks */
  onToggleLocked?: () => void
  /** Whether the user has admin permissions */
  canAdmin?: boolean
}

/**
 * Context menu for workflow block(s), opened at the right-click position. Supports multi-selection:
 * actions apply to all selected blocks. Rows, labels and enabled rules are the legacy menu's;
 * a divider there is `separatorBefore` on the row that follows it here.
 */
export function BlockMenu({
  isOpen,
  position,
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
  canRunFromBlock = false,
  runFromBlockDisabledReason,
  runDeniedReason,
  disableEdit = false,
  userCanEdit = true,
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

  const hasSingletonBlock = selectedBlocks.some((b) => !TriggerUtils.canDuplicateBlock(b.type))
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

  const getToggleEnabledLabel = () => {
    if (allEnabled) return 'Disable'
    if (allDisabled) return 'Enable'
    return 'Toggle enabled'
  }

  const getToggleLockedLabel = () => {
    if (allLocked) return 'Unlock'
    if (allUnlocked) return 'Lock'
    return 'Toggle lock'
  }

  const buildActions = (): MenuAction[] => {
    const actions: MenuAction[] = []
    let dividerPending = false
    const divider = () => {
      dividerPending = true
    }
    const add = (action: MenuAction) => {
      actions.push(
        dividerPending && actions.length > 0 ? { ...action, separatorBefore: true } : action
      )
      dividerPending = false
    }

    /* Clipboard actions */
    add({
      id: 'copy',
      label: 'Copy',
      icon: 'I006',
      onSelect: () => {
        onCopy()
        onClose()
      },
    })
    add({
      id: 'cut',
      label: 'Cut',
      icon: 'cut',
      disabled: disableEdit,
      onSelect: () => {
        onCut()
        onClose()
      },
    })
    add({
      id: 'paste',
      label: 'Paste',
      icon: 'paste',
      disabled: !userCanEdit || !hasClipboard,
      onSelect: () => {
        onPaste()
        onClose()
      },
    })
    if (!hasSingletonBlock) {
      add({
        id: 'duplicate',
        label: 'Duplicate',
        icon: 'duplicate',
        disabled: disableEdit,
        onSelect: () => {
          onDuplicate()
          onClose()
        },
      })
    }

    /* Toggle and edit actions */
    if (!allNoteBlocks) {
      divider()
      add({
        id: 'toggle-enabled',
        label: hasBlockWithDisabledParent ? 'Parent is disabled' : getToggleEnabledLabel(),
        icon: allDisabled ? 'enable' : 'disable',
        disabled: disableEdit || hasBlockWithDisabledParent,
        onSelect: () => {
          if (!disableEdit && !hasBlockWithDisabledParent) {
            onToggleEnabled()
            onClose()
          }
        },
      })
    }
    if (canRemoveFromSubflow) {
      add({
        id: 'remove-from-subflow',
        label: 'Remove from subflow',
        icon: 'I105',
        disabled: disableEdit,
        onSelect: () => {
          onRemoveFromSubflow()
          onClose()
        },
      })
    }
    if (canAdmin && onToggleLocked) {
      add({
        id: 'toggle-locked',
        label: hasBlockWithLockedParent ? 'Parent is locked' : getToggleLockedLabel(),
        icon: allLocked && !hasBlockWithLockedParent ? 'unlock' : 'lock',
        disabled: hasBlockWithLockedParent,
        onSelect: () => {
          if (!hasBlockWithLockedParent) {
            onToggleLocked()
            onClose()
          }
        },
      })
    }

    /* Single block actions */
    if (isSingleBlock) divider()
    if (isSingleBlock && !isSubflow) {
      add({
        id: 'rename',
        label: 'Rename',
        icon: 'I036',
        disabled: disableEdit,
        onSelect: () => {
          onRename()
          onClose()
        },
      })
    }
    if (isSingleBlock && allNoteBlocks) {
      add({
        id: 'add-image',
        label: 'Add image',
        icon: 'I059',
        disabled: disableEdit,
        onSelect: () => {
          onAddImage()
          onClose()
        },
      })
    }
    /* Not for a note: the panel editor renders nothing for one and clears it again, so the item
       would open an empty editor. */
    if (isSingleBlock && !allNoteBlocks) {
      add({
        id: 'open-editor',
        label: 'Open editor',
        icon: 'I038',
        onSelect: () => {
          onOpenEditor()
          onClose()
        },
      })
    }

    /* Run from/until block - only for single non-note block, not inside subflows */
    if (isSingleBlock && !allNoteBlocks && !isInsideSubflow) {
      divider()
      add({
        id: 'run-from-block',
        label: 'Run from block',
        icon: 'play',
        disabled: !canRunFromBlock || isExecuting,
        disabledReason: runFromBlockDisabledReason,
        onSelect: () => {
          if (canRunFromBlock && !isExecuting) {
            onRunFromBlock?.()
            onClose()
          }
        },
      })
      /* Hide "Run until" for triggers - they're always at the start */
      if (!hasTriggerBlock) {
        add({
          id: 'run-until-block',
          label: 'Run until block',
          icon: 'run-until',
          disabled: isExecuting || runDeniedReason !== undefined,
          disabledReason: runDeniedReason,
          onSelect: () => {
            if (!isExecuting && runDeniedReason === undefined) {
              onRunUntilBlock?.()
              onClose()
            }
          },
        })
      }
    }

    /* Destructive action */
    divider()
    add({
      id: 'delete',
      label: 'Delete',
      icon: 'trash',
      destructive: true,
      disabled: disableEdit,
      onSelect: () => {
        onDelete()
        onClose()
      },
    })

    return actions
  }

  return (
    <ContextMenu
      label={isSingleBlock ? 'Block actions' : 'Selected blocks actions'}
      point={isOpen ? position : null}
      onClose={onClose}
      actions={buildActions}
    />
  )
}
