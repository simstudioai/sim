'use client'

import { memo } from 'react'
import { PositionedMenu } from '@sim/emcn'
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
  position: { x: number; y: number }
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
  /** Set while the connection pauses editing: the edit commands stay, disabled with this reason. */
  editPausedReason?: string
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
  editPausedReason,
  selectedCount,
}: KnowledgeBaseContextMenuProps) {
  const single = selectedCount <= 1
  const paused = { disabled: Boolean(editPausedReason), disabledReason: editPausedReason }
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
        single && onRename && renameAction(onRename, paused),
        single && onViewTags && tagsAction(onViewTags, paused),
        moveToAction(moveOptions, onMove, { count: selectedCount, ...paused }),
        onDelete && deleteAction(onDelete, { count: selectedCount, ...paused }),
      ]}
    />
  )
})
