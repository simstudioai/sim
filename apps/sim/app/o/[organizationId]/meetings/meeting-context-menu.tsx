'use client'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@sim/emcn'
import { ArrowUpRight, Duplicate, Send, Trash } from '@sim/emcn/icons'

interface MeetingContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  onClose: () => void
  onOpen: () => void
  onCopyLink: () => void
  /** Present only where the viewer may share the meeting. */
  onShare?: () => void
  /** Present only where the viewer may delete the meeting. */
  onDelete?: () => void
}

/** Row actions for one meeting, anchored where the row was right-clicked. */
export function MeetingContextMenu({
  isOpen,
  position,
  onClose,
  onOpen,
  onCopyLink,
  onShare,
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
        <DropdownMenuItem onSelect={onOpen}>
          <ArrowUpRight />
          Open
        </DropdownMenuItem>
        {onShare && (
          <DropdownMenuItem onSelect={onShare}>
            <Send />
            Share
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={onCopyLink}>
          <Duplicate />
          Copy link
        </DropdownMenuItem>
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
