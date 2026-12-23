'use client'

import { PositionedMenu } from '@sim/emcn'
import { FolderPlus, Plus } from '@sim/emcn/icons'

interface EmptyAreaContextMenuProps {
  /**
   * Whether the context menu is open
   */
  isOpen: boolean
  /**
   * Position of the context menu
   */
  position: { x: number; y: number }
  /**
   * Ref for the menu element
   */
  menuRef: React.RefObject<HTMLDivElement | null>
  /**
   * Callback when menu should close
   */
  onClose: () => void
  /**
   * Callback when create workflow is clicked
   */
  onCreateWorkflow: () => void
  /**
   * Callback when create folder is clicked
   */
  onCreateFolder: () => void
  /**
   * Whether create workflow is disabled
   */
  disableCreateWorkflow?: boolean
  /**
   * Whether create folder is disabled
   */
  disableCreateFolder?: boolean
  /** Set while the connection pauses editing: both items stay, disabled with this reason. */
  editPausedReason?: string
}

/**
 * Context menu component for sidebar empty area.
 * Displays options to create a workflow or folder when right-clicking on empty space.
 */
export function EmptyAreaContextMenu({
  isOpen,
  position,
  menuRef,
  onClose,
  onCreateWorkflow,
  onCreateFolder,
  disableCreateWorkflow = false,
  disableCreateFolder = false,
  editPausedReason,
}: EmptyAreaContextMenuProps) {
  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      ref={menuRef}
      actions={() => [
        {
          label: 'New workflow',
          icon: Plus,
          disabled: Boolean(editPausedReason) || disableCreateWorkflow,
          disabledReason: editPausedReason,
          onSelect: onCreateWorkflow,
        },
        {
          label: 'New folder',
          icon: FolderPlus,
          disabled: Boolean(editPausedReason) || disableCreateFolder,
          disabledReason: editPausedReason,
          onSelect: onCreateFolder,
        },
      ]}
    />
  )
}
