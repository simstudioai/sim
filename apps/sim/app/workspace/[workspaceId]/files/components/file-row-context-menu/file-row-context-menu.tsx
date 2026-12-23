'use client'

import { memo } from 'react'
import { PositionedMenu } from '@sim/emcn'
import type { MoveOptionNode } from '@/app/workspace/[workspaceId]/components/folders'
import {
  copyIdAction,
  copyLinkAction,
  deleteAction,
  downloadAction,
  moveToAction,
  openInNewTabAction,
  pinAction,
  renameAction,
  shareAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'

interface FileRowContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  onClose: () => void
  onOpenInNewTab: () => void
  onCopyLink?: () => void
  onCopyId: () => void
  onDownload?: () => void
  onRename: () => void
  onDelete: () => void
  onMove?: (optionValue: string) => void
  onShare?: () => void
  onTogglePin: () => void
  /** Pin state of the right-clicked row, driving the Pin/Unpin label. */
  pinned: boolean
  moveOptions?: MoveOptionNode[]
  canEdit: boolean
  selectedCount: number
}

export const FileRowContextMenu = memo(function FileRowContextMenu({
  isOpen,
  position,
  onClose,
  onOpenInNewTab,
  onCopyLink,
  onCopyId,
  onDownload,
  onRename,
  onDelete,
  onMove,
  onShare,
  onTogglePin,
  pinned,
  moveOptions,
  canEdit,
  selectedCount,
}: FileRowContextMenuProps) {
  const single = selectedCount <= 1
  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      actions={() => [
        single && pinAction(onTogglePin, pinned),
        single && openInNewTabAction(onOpenInNewTab),
        single && onCopyLink && copyLinkAction(onCopyLink),
        single && copyIdAction(onCopyId),
        onDownload && downloadAction(onDownload, { count: selectedCount }),
        canEdit && single && onShare && shareAction(onShare),
        canEdit && single && renameAction(onRename),
        canEdit && moveToAction(moveOptions, onMove, { count: selectedCount }),
        canEdit && deleteAction(onDelete, { count: selectedCount }),
      ]}
    />
  )
})
