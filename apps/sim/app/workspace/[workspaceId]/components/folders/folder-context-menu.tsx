'use client'

import { memo } from 'react'
import { PositionedMenu } from '@sim/emcn'
import type { MoveOptionNode } from '@/app/workspace/[workspaceId]/components/folders/move-options'
import {
  copyIdAction,
  deleteAction,
  moveToAction,
  openInNewTabAction,
  pinAction,
  renameAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'

interface FolderContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  onClose: () => void
  onOpenInNewTab: () => void
  onRename: () => void
  onDelete: () => void
  onCopyId?: () => void
  onMove?: (optionValue: string) => void
  onTogglePin: () => void
  /** Pin state of the right-clicked folder, driving the Pin/Unpin label. */
  pinned: boolean
  moveOptions?: MoveOptionNode[]
  canEdit: boolean
  canDelete?: boolean
  deleteDisabledReason?: string
  /** Set while the connection pauses editing: the edit commands stay, disabled with this reason. */
  editPausedReason?: string
  selectedCount: number
}

/**
 * Row context menu for a folder, shared by the resource lists built on the generic folder
 * engine — Knowledge and Tables — so a folder offers the same actions on both.
 *
 * Files is deliberately not a consumer: a folder there routes through `FileRowContextMenu`
 * alongside the file rows it is selected with. Converging the two is follow-up work.
 *
 * Mirrors the resource-row menus (`KnowledgeBaseContextMenu`, `FileRowContextMenu`): a
 * `PositionedMenu` at the cursor, non-modal so the list behind it stays interactive. Folder
 * locking is deliberately absent: it is a workflow-only feature and is not extended to the other
 * resource trees.
 */
export const FolderContextMenu = memo(function FolderContextMenu({
  isOpen,
  position,
  onClose,
  onOpenInNewTab,
  onRename,
  onDelete,
  onCopyId,
  onMove,
  onTogglePin,
  pinned,
  moveOptions,
  canEdit,
  canDelete = canEdit,
  deleteDisabledReason,
  editPausedReason,
  selectedCount,
}: FolderContextMenuProps) {
  const single = selectedCount <= 1
  const paused = { disabled: Boolean(editPausedReason), disabledReason: editPausedReason }
  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      actions={() => [
        single && pinAction(onTogglePin, pinned),
        single && openInNewTabAction(onOpenInNewTab),
        single && onCopyId && copyIdAction(onCopyId),
        canEdit && single && renameAction(onRename, paused),
        canEdit && moveToAction(moveOptions, onMove, { count: selectedCount, ...paused }),
        canEdit &&
          canDelete &&
          deleteAction(onDelete, {
            count: selectedCount,
            disabled: Boolean(editPausedReason ?? deleteDisabledReason),
            disabledReason: editPausedReason ?? deleteDisabledReason,
          }),
      ]}
    />
  )
})
