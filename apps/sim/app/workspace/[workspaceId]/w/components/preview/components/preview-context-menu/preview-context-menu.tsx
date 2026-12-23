'use client'

import type { RefObject } from 'react'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
  PositionedMenu,
} from '@sim/emcn'
import { createPortal } from 'react-dom'

interface PreviewContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  menuRef: RefObject<HTMLDivElement | null>
  onClose: () => void
  onCopy: () => void
  onSearch?: () => void
  wrapText?: boolean
  onToggleWrap?: () => void
  /** When true, only shows Copy option (for subblock values) */
  copyOnly?: boolean
}

/**
 * Context menu for preview editor sidebar.
 * Provides copy, search, and display options.
 * Uses createPortal to render outside any transformed containers (like modals).
 */
export function PreviewContextMenu({
  isOpen,
  position,
  menuRef,
  onClose,
  onCopy,
  onSearch,
  wrapText,
  onToggleWrap,
  copyOnly = false,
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

      {!copyOnly && onSearch && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              onSearch()
              onClose()
            }}
          >
            Search
          </DropdownMenuItem>
        </>
      )}

      {!copyOnly && onToggleWrap && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem
            checked={wrapText}
            onCheckedChange={onToggleWrap}
            onSelect={(e) => e.preventDefault()}
          >
            Wrap text
          </DropdownMenuCheckboxItem>
        </>
      )}
    </PositionedMenu>,
    document.body
  )
}
