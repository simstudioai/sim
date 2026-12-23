'use client'

import { PositionedMenu } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { selectionToggleActionLabel } from '@/app/workspace/[workspaceId]/components/resource/selection-label'
import {
  copyIdAction,
  deleteAction,
  editAction,
  openAction,
  openInNewTabAction,
  toggleEnabledAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'

interface ChunkContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  onClose: () => void
  onOpenInNewTab?: () => void
  onEdit?: () => void
  onCopyContent?: () => void
  onToggleEnabled?: () => void
  onDelete?: () => void
  onAddChunk?: () => void
  isChunkEnabled?: boolean
  hasChunk: boolean
  /** New chunk waits on a document whose processing failed. */
  disableAddChunk?: boolean
  /** The chunk can't be edited (a synced document, or a reader): its open reads View. */
  readOnly?: boolean
  selectedCount: number
  enabledCount?: number
  disabledCount?: number
}

/**
 * Context menu for chunks table.
 * Shows chunk actions when right-clicking a row, or "New chunk" when right-clicking empty space.
 * Supports batch operations when multiple chunks are selected.
 */
export function ChunkContextMenu({
  isOpen,
  position,
  onClose,
  onOpenInNewTab,
  onEdit,
  onCopyContent,
  onToggleEnabled,
  onDelete,
  onAddChunk,
  isChunkEnabled = true,
  hasChunk,
  disableAddChunk = false,
  readOnly = false,
  selectedCount,
  enabledCount = 0,
  disabledCount = 0,
}: ChunkContextMenuProps) {
  const toggleLabel = selectionToggleActionLabel({
    selectedCount,
    enabledCount,
    disabledCount,
    isSelectedItemEnabled: isChunkEnabled,
  })

  const single = selectedCount <= 1

  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      actions={() =>
        hasChunk
          ? [
              single && onOpenInNewTab && openInNewTabAction(onOpenInNewTab),
              single && onCopyContent && copyIdAction(onCopyContent, 'Copy content'),
              single && onEdit && (readOnly ? openAction(onEdit, 'View') : editAction(onEdit)),
              onToggleEnabled && toggleEnabledAction(toggleLabel, onToggleEnabled),
              onDelete && deleteAction(onDelete, { count: selectedCount }),
            ]
          : [
              onAddChunk && {
                label: 'New chunk',
                icon: Plus,
                disabled: disableAddChunk,
                disabledReason: 'Processing failed',
                onSelect: onAddChunk,
              },
            ]
      }
    />
  )
}
