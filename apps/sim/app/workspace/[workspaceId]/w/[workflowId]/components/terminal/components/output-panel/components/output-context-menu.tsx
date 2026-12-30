'use client'

import { memo, type RefObject } from 'react'
import { PositionedMenu } from '@sim/emcn'
import { Duplicate, Search } from '@sim/emcn/icons'
import type { ContextMenuPosition } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/terminal/types'

export interface OutputContextMenuProps {
  isOpen: boolean
  position: ContextMenuPosition
  menuRef: RefObject<HTMLDivElement | null>
  onClose: () => void
  onCopySelection: () => void
  onCopyAll: () => void
  onSearch: () => void
  hasSelection: boolean
}

/**
 * Right-click menu for the terminal output panel: copy and search, like a native text view.
 * The display options live in the terminal's one `⋯` menu.
 */
export const OutputContextMenu = memo(function OutputContextMenu({
  isOpen,
  position,
  menuRef,
  onClose,
  onCopySelection,
  onCopyAll,
  onSearch,
  hasSelection,
}: OutputContextMenuProps) {
  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      ref={menuRef}
      actions={[
        {
          id: 'copy-selection',
          label: 'Copy selection',
          icon: Duplicate,
          disabled: !hasSelection,
          disabledReason: 'Select output to copy',
          onSelect: onCopySelection,
        },
        { id: 'copy-all', label: 'Copy all', icon: Duplicate, onSelect: onCopyAll },
        { id: 'search', label: 'Search', icon: Search, onSelect: onSearch },
      ]}
    />
  )
})
