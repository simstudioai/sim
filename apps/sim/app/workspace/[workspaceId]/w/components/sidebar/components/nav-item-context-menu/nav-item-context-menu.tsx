'use client'

import { PositionedMenu } from '@sim/emcn'
import { openInNewTabAction } from '@/app/workspace/[workspaceId]/components/row-actions'

interface NavItemContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  menuRef: React.RefObject<HTMLDivElement | null>
  onClose: () => void
  onOpenInNewTab: () => void
}

export function NavItemContextMenu({
  isOpen,
  position,
  menuRef,
  onClose,
  onOpenInNewTab,
}: NavItemContextMenuProps) {
  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      ref={menuRef}
      actions={() => [openInNewTabAction(onOpenInNewTab)]}
    />
  )
}
