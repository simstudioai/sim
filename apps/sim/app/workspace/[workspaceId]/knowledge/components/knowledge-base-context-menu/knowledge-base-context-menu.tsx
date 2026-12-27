'use client'

import { memo } from 'react'
import { type MenuPosition, PositionedMenu } from '@sim/emcn'
import type { MoveOptionNode } from '@/app/workspace/[workspaceId]/components/folders'
import {
  copyIdAction,
  deleteAction,
  exportAction,
  moveToAction,
  openInNewTabAction,
  pinAction,
  renameAction,
  tagsAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'

interface KnowledgeBaseContextMenuProps {
  isOpen: boolean
  position: MenuPosition
  onClose: () => void
  onOpenInNewTab?: () => void
  onViewTags?: () => void
  onCopyId?: () => void
  onExport?: () => void
  onTogglePin?: () => void
  /** Pin state of the right-clicked base, driving the Pin/Unpin label. */
  pinned?: boolean
  /** Opens the base's name and description dialog. */
  onRename?: () => void
  onDelete?: () => void
  /** Files the base under another folder; the value is a folder id or the root sentinel. */
  onMove?: (optionValue: string) => void
  moveOptions?: MoveOptionNode[]
  selectedCount: number
}

/**
 * Context menu component for knowledge base cards.
 */
export const KnowledgeBaseContextMenu = memo(function KnowledgeBaseContextMenu({
  isOpen,
  position,
  onClose,
  onOpenInNewTab,
  onViewTags,
  onCopyId,
  onExport,
  onTogglePin,
  pinned = false,
  onRename,
  onDelete,
  onMove,
  moveOptions,
  selectedCount,
}: KnowledgeBaseContextMenuProps) {
  const single = selectedCount <= 1
  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      actions={() => [
        single && onTogglePin && pinAction(onTogglePin, pinned),
        single && onOpenInNewTab && openInNewTabAction(onOpenInNewTab),
        single && onCopyId && copyIdAction(onCopyId),
        single && onExport && exportAction(onExport),
        single && onRename && renameAction(onRename),
        single && onViewTags && tagsAction(onViewTags),
        moveToAction(moveOptions, onMove, { count: selectedCount }),
        onDelete && deleteAction(onDelete, { count: selectedCount }),
      ]}
    />
  )
})
