'use client'

import { PositionedMenu } from '@sim/emcn'
import {
  copyLinkAction,
  deleteAction,
  openInNewTabAction,
  renameAction,
  shareAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'

interface MeetingContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  onClose: () => void
  onOpenInNewTab: () => void
  onCopyLink: () => void
  /** Present only where the viewer may share the meeting. */
  onShare?: () => void
  /** Present only where the viewer may rename the meeting. */
  onRename?: () => void
  /** Present only where the viewer may delete the meeting. */
  onDelete?: () => void
}

/**
 * Row actions for one meeting, anchored where the row was right-clicked. Copy link lives here and
 * in Share, never on the meeting page's trail.
 */
export function MeetingContextMenu({
  isOpen,
  position,
  onClose,
  onOpenInNewTab,
  onCopyLink,
  onShare,
  onRename,
  onDelete,
}: MeetingContextMenuProps) {
  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      actions={() => [
        openInNewTabAction(onOpenInNewTab),
        copyLinkAction(onCopyLink),
        onShare && shareAction(onShare),
        onRename && renameAction(onRename),
        onDelete && deleteAction(onDelete),
      ]}
    />
  )
}
