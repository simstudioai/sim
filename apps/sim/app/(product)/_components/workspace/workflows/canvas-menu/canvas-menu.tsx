'use client'

import { ContextMenu, type MenuAction } from '@sim/emcn/menu'

/**
 * Props for CanvasMenu component
 */
interface CanvasMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  onClose: () => void
  onUndo: () => void
  onRedo: () => void
  onPaste: () => void
  onAddBlock: () => void
  /** The shared Auto layout action, with its own guards. */
  autoLayout: { run: () => unknown; disabled: boolean; disabledReason?: string }
  onFitToView: () => void
  onOpenLogs: () => void
  onOpenSearchReplace: () => void
  onToggleVariables: () => void
  onToggleWorkflowLock?: () => void
  isVariablesOpen?: boolean
  hasClipboard?: boolean
  disableEdit?: boolean
  canAdmin?: boolean
  canUndo?: boolean
  canRedo?: boolean
  /** Whether all blocks in the workflow are locked */
  allBlocksLocked?: boolean
  /** Whether the workflow has any blocks */
  hasBlocks?: boolean
}

/**
 * Context menu for the workflow canvas: canvas-level actions when right-clicking empty space. The
 * legacy rows and enabled rules, without the floating chat's toggle.
 */
export function CanvasMenu({
  isOpen,
  position,
  onClose,
  onUndo,
  onRedo,
  onPaste,
  onAddBlock,
  autoLayout,
  onFitToView,
  onOpenLogs,
  onOpenSearchReplace,
  onToggleVariables,
  onToggleWorkflowLock,
  isVariablesOpen = false,
  hasClipboard = false,
  disableEdit = false,
  canAdmin = false,
  canUndo = false,
  canRedo = false,
  allBlocksLocked = false,
  hasBlocks = false,
}: CanvasMenuProps) {
  const buildActions = (): MenuAction[] => {
    const actions: MenuAction[] = [
      // History actions
      {
        id: 'undo',
        label: 'Undo',
        icon: 'I055',
        disabled: disableEdit || !canUndo,
        onSelect: () => {
          onUndo()
          onClose()
        },
      },
      {
        id: 'redo',
        label: 'Redo',
        icon: 'I065',
        disabled: disableEdit || !canRedo,
        onSelect: () => {
          onRedo()
          onClose()
        },
      },
      {
        id: 'paste',
        label: 'Paste',
        icon: 'paste',
        disabled: disableEdit || !hasClipboard,
        onSelect: () => {
          onPaste()
          onClose()
        },
      },
      // Edit and creation actions
      {
        id: 'add-block',
        label: 'Add block',
        icon: 'I074',
        separatorBefore: true,
        disabled: disableEdit,
        onSelect: () => {
          onAddBlock()
          onClose()
        },
      },
      {
        id: 'auto-layout',
        label: 'Auto layout',
        icon: 'layout',
        disabled: autoLayout.disabled,
        disabledReason: autoLayout.disabledReason,
        onSelect: () => {
          void autoLayout.run()
          onClose()
        },
      },
    ]
    if (canAdmin && onToggleWorkflowLock) {
      actions.push({
        id: 'toggle-workflow-lock',
        label: allBlocksLocked ? 'Unlock workflow' : 'Lock workflow',
        icon: allBlocksLocked ? 'unlock' : 'lock',
        disabled: !hasBlocks,
        onSelect: () => {
          onToggleWorkflowLock()
          onClose()
        },
      })
    }
    actions.push(
      {
        id: 'fit-to-view',
        label: 'Fit to view',
        icon: 'I060',
        onSelect: () => {
          onFitToView()
          onClose()
        },
      },
      // Navigation actions
      {
        id: 'search-replace',
        label: 'Search and replace',
        icon: 'I089',
        separatorBefore: true,
        onSelect: () => {
          onOpenSearchReplace()
          onClose()
        },
      },
      {
        id: 'open-logs',
        label: 'Open logs',
        icon: 'I075',
        onSelect: () => {
          onOpenLogs()
          onClose()
        },
      },
      {
        id: 'toggle-variables',
        label: isVariablesOpen ? 'Close variables' : 'Open variables',
        icon: 'type-json',
        onSelect: () => {
          onToggleVariables()
          onClose()
        },
      }
    )
    return actions
  }

  return (
    <ContextMenu
      label='Canvas actions'
      point={isOpen ? position : null}
      onClose={onClose}
      actions={buildActions}
    />
  )
}
