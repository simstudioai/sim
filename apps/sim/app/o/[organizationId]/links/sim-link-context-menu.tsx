'use client'

import { PositionedMenu } from '@sim/emcn'
import {
  copyLinkAction,
  deleteAction,
  editAction,
  openInNewTabAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'

interface SimLinkContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  onClose: () => void
  onOpen: () => void
  onCopyLink: () => void
  /** Present only when the viewer may edit the link. */
  onEdit?: () => void
  /** Present only when the viewer may delete the link. */
  onDelete?: () => void
}

/** Row actions for one Sim link, anchored where the row was right-clicked. */
export function SimLinkContextMenu({
  isOpen,
  position,
  onClose,
  onOpen,
  onCopyLink,
  onEdit,
  onDelete,
}: SimLinkContextMenuProps) {
  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      actions={() => [
        openInNewTabAction(onOpen),
        copyLinkAction(onCopyLink),
        onEdit && editAction(onEdit),
        onDelete && deleteAction(onDelete),
      ]}
    />
  )
}
