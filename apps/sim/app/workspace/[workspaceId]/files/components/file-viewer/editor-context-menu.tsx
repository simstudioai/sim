'use client'

import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  PositionedMenu,
} from '@sim/emcn'
import { Blimp, Clipboard, Duplicate, Scissors, SelectAll } from '@sim/emcn/icons'
import { formatShortcut } from '@/lib/core/utils/platform'

interface EditorContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  onClose: () => void
  hasSelection: boolean
  canEdit: boolean
  onCut: () => void
  onCopy: () => void
  onCopyAll: () => void
  onPaste: () => void
  onSelectAll: () => void
  /** Adds the current selection to Chat as a reference. Omit to hide the item. */
  onAddToChat?: () => void
}

export function EditorContextMenu({
  isOpen,
  position,
  onClose,
  hasSelection,
  canEdit,
  onCut,
  onCopy,
  onCopyAll,
  onPaste,
  onSelectAll,
  onAddToChat,
}: EditorContextMenuProps) {
  return (
    <PositionedMenu open={isOpen} position={position} onClose={onClose} sideOffset={2}>
      {onAddToChat && (
        <>
          <DropdownMenuItem disabled={!hasSelection} onSelect={onAddToChat}>
            <Blimp />
            Add to chat
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      {canEdit && (
        <DropdownMenuItem disabled={!hasSelection} onSelect={onCut}>
          <Scissors />
          Cut
          <DropdownMenuShortcut>{formatShortcut('X')}</DropdownMenuShortcut>
        </DropdownMenuItem>
      )}
      <DropdownMenuItem disabled={!hasSelection} onSelect={onCopy}>
        <Duplicate />
        Copy
        <DropdownMenuShortcut>{formatShortcut('C')}</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onCopyAll}>
        <Duplicate />
        Copy all
      </DropdownMenuItem>
      {canEdit && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onPaste}>
            <Clipboard />
            Paste
            <DropdownMenuShortcut>{formatShortcut('V')}</DropdownMenuShortcut>
          </DropdownMenuItem>
        </>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={onSelectAll}>
        <SelectAll />
        Select all
        <DropdownMenuShortcut>{formatShortcut('A')}</DropdownMenuShortcut>
      </DropdownMenuItem>
    </PositionedMenu>
  )
}
