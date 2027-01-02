'use client'

import { DropdownMenuSeparator, MenuActionItems } from '@sim/emcn'
import { Blimp, Clipboard, Duplicate, Eraser, Plus, Settings, X } from '@sim/emcn/icons'
import { formatShortcut, isMacPlatform } from '@/lib/core/utils/platform'
import {
  ResourceZoomMenuItems,
  type ResourceZoomState,
} from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/resource-zoom-menu-items'
import { useSettingsNavigation } from '@/hooks/use-settings-navigation'

/** Why a selection command is unavailable; shared with the toolbar's Add to chat. */
export const SELECT_TEXT_FIRST = 'Select text first'

interface TerminalMenuItemsProps {
  /** Whether the terminal has a selection, gating Add to chat and Copy. */
  hasSelection: boolean
  /** Adds the selection to the chat composer; absent where no composer takes context. */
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
  screenReaderMode: boolean
  onToggleScreenReaderMode: () => void
}

/**
 * The terminal's commands, shared by its right-click menu and its toolbar `⋯`.
 *
 * xterm.js renders into a canvas and drives input through an offscreen
 * textarea, so the shell's native editable menu targets that empty textarea and
 * does nothing useful. These rows go through xterm's own selection and the PTY
 * instead, and Cut is absent because scrollback cannot be cut from. Shortcut
 * hints appear only on macOS: elsewhere Ctrl+K, Ctrl+T and Ctrl+W belong to the
 * shell (kill-line, transpose, delete word), so the terminal claims none of them.
 */
export function TerminalMenuItems({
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
  screenReaderMode,
  onToggleScreenReaderMode,
}: TerminalMenuItemsProps) {
  const { navigateToSettings } = useSettingsNavigation()
  const macShortcut = (key: string) => (isMacPlatform() ? formatShortcut(key) : undefined)

  return (
    <>
      <MenuActionItems
        actions={[
          onAddToChat && {
            label: 'Add to chat',
            icon: Blimp,
            disabled: !hasSelection,
            disabledReason: SELECT_TEXT_FIRST,
            onSelect: onAddToChat,
          },
          {
            label: 'Copy',
            icon: Duplicate,
            disabled: !hasSelection,
            disabledReason: SELECT_TEXT_FIRST,
            separatorBefore: true,
            onSelect: onCopy,
          },
          { label: 'Paste', icon: Clipboard, onSelect: onPaste },
          { label: 'Clear', icon: Eraser, shortcut: macShortcut('K'), onSelect: onClear },
        ]}
      />
      <DropdownMenuSeparator />
      <ResourceZoomMenuItems
        onZoomIn={onZoomIn}
        onZoomOut={onZoomOut}
        onActualSize={onActualSize}
        zoom={zoom}
      />
      <DropdownMenuSeparator />
      <MenuActionItems
        actions={[
          { label: 'New terminal', icon: Plus, shortcut: macShortcut('T'), onSelect: onNewTab },
          {
            label: 'Close terminal',
            icon: X,
            shortcut: macShortcut('W'),
            onSelect: onCloseTerminal,
          },
          {
            label: 'Screen reader mode',
            checked: screenReaderMode,
            separatorBefore: true,
            onSelect: onToggleScreenReaderMode,
          },
          {
            label: 'Desktop settings',
            icon: Settings,
            separatorBefore: true,
            onSelect: () => navigateToSettings({ section: 'desktop' }),
          },
        ]}
      />
    </>
  )
}
