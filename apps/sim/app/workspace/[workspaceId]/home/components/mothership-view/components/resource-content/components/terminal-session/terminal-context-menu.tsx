'use client'

import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  PositionedMenu,
} from '@sim/emcn'
import { Blimp, Clipboard, Duplicate, Plus, Settings, Trash, X } from '@sim/emcn/icons'
import { formatShortcut } from '@/lib/core/utils/platform'
import {
  ResourceZoomMenuItems,
  type ResourceZoomState,
} from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/resource-zoom-menu-items'
import { useSettingsNavigation } from '@/hooks/use-settings-navigation'

interface TerminalContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  menuRef: React.RefObject<HTMLDivElement | null>
  onClose: () => void
  /** Whether the terminal currently has a selection, gating Copy. */
  hasSelection: boolean
  /** Adds the captured selection to the active chat composer. */
  onAddToChat?: () => void
  onCopy: () => void
  onPaste: () => void
  onClear: () => void
  onZoomIn: () => void
  onZoomOut: () => void
  onActualSize: () => void
  zoom: ResourceZoomState
  onNewTab: () => void
  /** Closes this terminal (deliberately offered even for the only one left). */
  onCloseTerminal: () => void
}

/**
 * Right-click menu for the terminal surface.
 *
 * xterm.js renders into a canvas and drives input through an offscreen
 * textarea, so the shell's native editable menu (Cut/Copy/Paste/Select All)
 * targets that empty textarea and does nothing useful. These actions go
 * through xterm's own selection and the PTY instead, which is what makes them
 * work — and Cut is absent because a terminal's scrollback cannot be cut from.
 *
 * Every action is scoped to the terminal that was right-clicked rather than
 * "the active one", so the menu stays correct no matter which terminal owns
 * focus. Positioning mirrors the sidebar's context menu: a zero-size trigger
 * pinned at the cursor, so the platform's dropdown owns the popover behaviour
 * (focus, dismissal, collision handling) rather than a hand-rolled one.
 */
export function TerminalContextMenu({
  isOpen,
  position,
  menuRef,
  onClose,
  hasSelection,
  onAddToChat,
  onCopy,
  onPaste,
  onClear,
  onZoomIn,
  onZoomOut,
  onActualSize,
  zoom,
  onNewTab,
  onCloseTerminal,
}: TerminalContextMenuProps) {
  const { navigateToSettings } = useSettingsNavigation()
  const run = (action: () => void) => () => {
    action()
    onClose()
  }

  return (
    <PositionedMenu open={isOpen} position={position} onClose={onClose} ref={menuRef}>
      {onAddToChat && (
        <>
          <DropdownMenuItem onSelect={run(onAddToChat)}>
            <Blimp />
            Add to chat
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuItem disabled={!hasSelection} onSelect={run(onCopy)}>
        <Duplicate />
        Copy
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={run(onPaste)}>
        <Clipboard />
        Paste
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={run(onClear)}>
        <Trash />
        Clear
        <DropdownMenuShortcut>{formatShortcut('R')}</DropdownMenuShortcut>
      </DropdownMenuItem>

      <DropdownMenuSeparator />

      <ResourceZoomMenuItems
        onZoomIn={run(onZoomIn)}
        onZoomOut={run(onZoomOut)}
        onActualSize={run(onActualSize)}
        zoom={zoom}
      />

      <DropdownMenuSeparator />

      <DropdownMenuItem onSelect={run(onNewTab)}>
        <Plus />
        New terminal
        <DropdownMenuShortcut>{formatShortcut('T')}</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={run(onCloseTerminal)}>
        <X />
        Close terminal
        <DropdownMenuShortcut>{formatShortcut('W')}</DropdownMenuShortcut>
      </DropdownMenuItem>

      <DropdownMenuSeparator />

      <DropdownMenuItem onSelect={run(() => navigateToSettings({ section: 'desktop' }))}>
        <Settings />
        Desktop settings
      </DropdownMenuItem>
    </PositionedMenu>
  )
}
