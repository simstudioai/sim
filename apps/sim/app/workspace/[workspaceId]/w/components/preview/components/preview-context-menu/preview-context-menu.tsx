'use client'

import type { RefObject } from 'react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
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
    <DropdownMenu open={isOpen} onOpenChange={(open) => !open && onClose()} modal={false}>
      <DropdownMenuTrigger asChild>
        <div
          style={{
            position: 'fixed',
            left: `${position.x}px`,
            top: `${position.y}px`,
            width: '1px',
            height: '1px',
            pointerEvents: 'none',
          }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        ref={menuRef}
        align='start'
        side='bottom'
        sideOffset={4}
        width='menu'
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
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
      </DropdownMenuContent>
    </DropdownMenu>,
    document.body
  )
}
