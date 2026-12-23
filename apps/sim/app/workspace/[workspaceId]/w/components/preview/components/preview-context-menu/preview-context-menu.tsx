'use client'

import type { RefObject } from 'react'
import { DropdownMenuItem, PositionedMenu } from '@sim/emcn'
import { createPortal } from 'react-dom'

interface PreviewContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  menuRef: RefObject<HTMLDivElement | null>
  onClose: () => void
  onCopy: () => void
}

/**
 * Copy menu for a value in the preview editor sidebar, portalled so a transformed container
 * (a modal) does not offset it.
 */
export function PreviewContextMenu({
  isOpen,
  position,
  menuRef,
  onClose,
  onCopy,
}: PreviewContextMenuProps) {
  if (typeof document === 'undefined') return null

  return createPortal(
    <PositionedMenu open={isOpen} position={position} onClose={onClose} ref={menuRef}>
      <DropdownMenuItem
        onSelect={() => {
          onCopy()
          onClose()
        }}
      >
        Copy
      </DropdownMenuItem>
    </PositionedMenu>,
    document.body
  )
}
