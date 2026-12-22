'use client'

import { memo, type RefObject } from 'react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@sim/emcn'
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
 * Displays copy, search, and display options for the code viewer. The display
 * toggles keep the menu open.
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
          disabled={!hasSelection}
          onSelect={() => {
            onCopySelection()
            onClose()
          }}
        >
          Copy selection
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            onCopyAll()
            onClose()
          }}
        >
          Copy all
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            onSearch()
            onClose()
          }}
        >
          Search
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={structuredView}
          onCheckedChange={onToggleStructuredView}
          onSelect={(e) => e.preventDefault()}
        >
          Structured view
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={wrapText}
          onCheckedChange={onToggleWrap}
          onSelect={(e) => e.preventDefault()}
        >
          Wrap text
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={openOnRun}
          onCheckedChange={onToggleOpenOnRun}
          onSelect={(e) => e.preventDefault()}
        >
          Open on run
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            onClearConsole()
            onClose()
          }}
        >
          Clear console
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
})
