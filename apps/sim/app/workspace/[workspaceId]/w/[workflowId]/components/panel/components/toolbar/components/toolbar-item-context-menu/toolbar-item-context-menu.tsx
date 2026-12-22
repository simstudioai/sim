'use client'

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@sim/emcn'

interface ToolbarItemContextMenuProps {
  /**
   * Whether the context menu is open
   */
  isOpen: boolean
  /**
   * Position of the context menu
   */
  position: { x: number; y: number }
  /**
   * Ref for the menu element
   */
  menuRef: React.RefObject<HTMLDivElement | null>
  /**
   * Callback when menu should close
   */
  onClose: () => void
  /**
   * Callback when add to canvas is clicked
   */
  onAddToCanvas: () => void
  /**
   * Callback when view documentation is clicked
   */
  onViewDocumentation?: () => void
  /**
   * Whether the view documentation option should be shown
   */
  showViewDocumentation?: boolean
}

/**
 * Context menu component for toolbar items (triggers and blocks).
 * Displays options to add to canvas and view documentation.
 */
export function ToolbarItemContextMenu({
  isOpen,
  position,
  menuRef,
  onClose,
  onAddToCanvas,
  onViewDocumentation,
  showViewDocumentation = false,
}: ToolbarItemContextMenuProps) {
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
          onSelect={() => {
            onAddToCanvas()
            onClose()
          }}
        >
          Add to canvas
        </DropdownMenuItem>
        {showViewDocumentation && onViewDocumentation && (
          <DropdownMenuItem
            onSelect={() => {
              onViewDocumentation()
              onClose()
            }}
          >
            View documentation
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
