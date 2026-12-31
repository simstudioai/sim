'use client'

import { memo, type RefObject } from 'react'
import { Popover, PopoverAnchor, PopoverContent, PopoverDivider, PopoverItem } from '@sim/emcn'
import type { ContextMenuPosition } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/terminal/types'

export interface OutputContextMenuProps {
  isOpen: boolean
  position: ContextMenuPosition
  menuRef: RefObject<HTMLDivElement | null>
  onClose: () => void
  onCopySelection: () => void
  onCopyAll: () => void
  onSearch: () => void
  structuredView: boolean
  onToggleStructuredView: () => void
  wrapText: boolean
  onToggleWrap: () => void
  openOnRun: boolean
  onToggleOpenOnRun: () => void
  onClearConsole: () => void
  hasSelection: boolean
}

/**
 * Context menu for terminal output panel (right side).
 * Displays copy, search, and display options for the code viewer.
 */
export const OutputContextMenu = memo(function OutputContextMenu({
  isOpen,
  position,
  menuRef,
  onClose,
  onCopySelection,
  onCopyAll,
  onSearch,
  structuredView,
  onToggleStructuredView,
  wrapText,
  onToggleWrap,
  openOnRun,
  onToggleOpenOnRun,
  onClearConsole,
  hasSelection,
}: OutputContextMenuProps) {
  return (
    <Popover open={isOpen} onOpenChange={(open) => !open && onClose()} size='sm'>
      <PopoverAnchor
        style={{
          position: 'fixed',
          left: `${position.x}px`,
          top: `${position.y}px`,
          width: '1px',
          height: '1px',
        }}
      />
      <PopoverContent ref={menuRef} align='start' side='bottom' sideOffset={4}>
        {/* Copy and search actions */}
        <PopoverItem
          disabled={!hasSelection}
          onClick={() => {
            onCopySelection()
            onClose()
          }}
        >
          Copy selection
        </PopoverItem>
        <PopoverItem
          onClick={() => {
            onCopyAll()
            onClose()
          }}
        >
          Copy all
        </PopoverItem>
        <PopoverItem
          onClick={() => {
            onSearch()
            onClose()
          }}
        >
          Search
        </PopoverItem>

        {/* Display settings - toggles don't close menu */}
        <PopoverDivider />
        <PopoverItem showCheck={structuredView} onClick={onToggleStructuredView}>
          Structured view
        </PopoverItem>
        <PopoverItem showCheck={wrapText} onClick={onToggleWrap}>
          Wrap text
        </PopoverItem>
        <PopoverItem showCheck={openOnRun} onClick={onToggleOpenOnRun}>
          Open on run
        </PopoverItem>

        {/* Destructive action */}
        <PopoverDivider />
        <PopoverItem
          onClick={() => {
            onClearConsole()
            onClose()
          }}
        >
          Clear console
        </PopoverItem>
      </PopoverContent>
    </Popover>
  )
})
