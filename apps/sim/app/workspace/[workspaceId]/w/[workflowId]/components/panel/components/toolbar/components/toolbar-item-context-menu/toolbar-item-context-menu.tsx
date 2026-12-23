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
  /** Opens the item's docs; left out when it has none. */
  onViewDocumentation?: () => void
}

/**
 * Context menu for toolbar items (triggers and blocks): Add to canvas and Open docs.
 */
export function ToolbarItemContextMenu({
  isOpen,
  position,
  menuRef,
  onClose,
  onAddToCanvas,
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
        onAddToCanvas && { label: 'Add to canvas', icon: Plus, onSelect: run(onAddToCanvas) },
        onViewDocumentation && {
          label: 'Open docs',
          icon: ArrowUpRight,
          onSelect: run(onViewDocumentation),
        },
      ]}
    />
  )
}
