'use client'

import { PositionedMenu } from '@sim/emcn'
import { ArrowUpRight, Plus } from '@sim/emcn/icons'

interface ToolbarItemContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  menuRef: React.RefObject<HTMLDivElement | null>
  onClose: () => void
  /** Adds the item to the canvas; left out for someone who can't edit the workflow. */
  onAddToCanvas?: () => void
  /** Why Add to canvas is paused (offline); the row stays, disabled. */
  addPausedReason?: string
  /** Opens the item's docs; left out when it has none. */
  onViewDocumentation?: () => void
}

/**
 * Context menu for toolbar items (triggers and blocks): Add to canvas and Open documentation.
 */
export function ToolbarItemContextMenu({
  isOpen,
  position,
  menuRef,
  onClose,
  onAddToCanvas,
  addPausedReason,
  onViewDocumentation,
}: ToolbarItemContextMenuProps) {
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
        onAddToCanvas && {
          label: 'Add to canvas',
          icon: Plus,
          disabled: Boolean(addPausedReason),
          disabledReason: addPausedReason,
          onSelect: run(onAddToCanvas),
        },
        onViewDocumentation && {
          label: 'Open documentation',
          icon: ArrowUpRight,
          onSelect: run(onViewDocumentation),
        },
      ]}
    />
  )
}
