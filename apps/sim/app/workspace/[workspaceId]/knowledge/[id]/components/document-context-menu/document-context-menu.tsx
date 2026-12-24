'use client'

import { PositionedMenu } from '@sim/emcn'
import { RefreshCw, Upload } from '@sim/emcn/icons'
import { selectionToggleActionLabel } from '@/app/workspace/[workspaceId]/components/resource/selection-label'
import {
  copyIdAction,
  deleteAction,
  openAction,
  openInNewTabAction,
  renameAction,
  tagsAction,
  toggleEnabledAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'

const PROCESSING_REASON = 'Available once processing finishes'

interface DocumentContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  onClose: () => void
  onOpenInNewTab?: () => void
  onCopyId?: () => void
  onOpenSource?: () => void
  onRename?: () => void
  onToggleEnabled?: () => void
  onViewTags?: () => void
  onRetry?: () => void
  onDelete?: () => void
  onAddDocument?: () => void
  isDocumentEnabled?: boolean
  hasDocument: boolean
  /** The document is still processing, so Enable/Disable and Delete wait for it. */
  isProcessing?: boolean
  /** The document is queued, so Enable/Disable waits for it. */
  isPending?: boolean
  selectedCount: number
  enabledCount?: number
  disabledCount?: number
  hasExactToggleCount?: boolean
  /** Set while the connection pauses editing: the edit commands stay, disabled with this reason. */
  editPausedReason?: string
}

/**
 * Context menu for documents table.
 * Shows document actions when right-clicking a row, or "Add Document" when right-clicking empty space.
 * Supports batch operations when multiple documents are selected.
 */
export function DocumentContextMenu({
  isOpen,
  position,
  onClose,
  onOpenInNewTab,
  onCopyId,
  onOpenSource,
  onRename,
  onToggleEnabled,
  onViewTags,
  onRetry,
  onDelete,
  onAddDocument,
  isDocumentEnabled = true,
  hasDocument,
  isProcessing = false,
  isPending = false,
  selectedCount,
  enabledCount = 0,
  disabledCount = 0,
  hasExactToggleCount = true,
  editPausedReason,
}: DocumentContextMenuProps) {
  const toggleLabel = selectionToggleActionLabel({
    selectedCount,
    enabledCount,
    disabledCount,
    isSelectedItemEnabled: isDocumentEnabled,
    hasExactAffectedCount: hasExactToggleCount,
  })

  const single = selectedCount <= 1
  const paused = { disabled: Boolean(editPausedReason), disabledReason: editPausedReason }

  if (!hasDocument && !onAddDocument) return null

  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      actions={() =>
        hasDocument
          ? [
              single && onOpenInNewTab && openInNewTabAction(onOpenInNewTab),
              single && onOpenSource && openAction(onOpenSource, 'Open source'),
              single && onCopyId && copyIdAction(onCopyId),
              single && onRename && renameAction(onRename, paused),
              single && onViewTags && tagsAction(onViewTags, paused),
              onToggleEnabled &&
                toggleEnabledAction(toggleLabel, onToggleEnabled, {
                  disabled: paused.disabled || isProcessing || isPending,
                  disabledReason: editPausedReason ?? PROCESSING_REASON,
                }),
              single &&
                onRetry && {
                  label: 'Retry indexing',
                  icon: RefreshCw,
                  onSelect: onRetry,
                  ...paused,
                },
              onDelete &&
                deleteAction(onDelete, {
                  count: selectedCount,
                  disabled: paused.disabled || isProcessing,
                  disabledReason: editPausedReason ?? PROCESSING_REASON,
                }),
            ]
          : [
              onAddDocument && {
                label: 'Upload documents',
                icon: Upload,
                onSelect: onAddDocument,
                ...paused,
              },
            ]
      }
    />
  )
}
