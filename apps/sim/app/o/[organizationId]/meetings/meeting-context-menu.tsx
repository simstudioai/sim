'use client'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@sim/emcn'
import { ArrowUpRight, Duplicate, Trash, Undo } from '@sim/emcn/icons'

interface MeetingContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  onClose: () => void
  /** Each action is present only where it applies to the meeting and the viewer. */
  onOpen?: () => void
  onCopyLink?: () => void
  onRestore?: () => void
  onDelete?: () => void
}

/** Row actions for one meeting, anchored where the row was right-clicked. */
export function MeetingContextMenu({
  isOpen,
  position,
  onClose,
  onOpen,
  onCopyLink,
  onRestore,
  onDelete,
}: MeetingContextMenuProps) {
  return (
    <DropdownMenu open={isOpen} onOpenChange={(open) => !open && onClose()} modal={false}>
      <DropdownMenuTrigger asChild>
        <div
          className='pointer-events-none fixed size-px'
          style={{ left: `${position.x}px`, top: `${position.y}px` }}
          tabIndex={-1}
          aria-hidden
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align='start'
        side='bottom'
        sideOffset={4}
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        {onOpen && (
          <DropdownMenuItem onSelect={onOpen}>
            <ArrowUpRight />
            Open
          </DropdownMenuItem>
        )}
        {onCopyLink && (
          <DropdownMenuItem onSelect={onCopyLink}>
            <Duplicate />
            Copy link
          </DropdownMenuItem>
        )}
        {onRestore && (
          <DropdownMenuItem onSelect={onRestore}>
            <Undo />
            Restore
          </DropdownMenuItem>
        )}
        {onDelete && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onDelete}>
              <Trash />
              Delete
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
