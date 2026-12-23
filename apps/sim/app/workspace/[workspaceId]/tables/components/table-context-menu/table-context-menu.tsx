'use client'

import { PositionedMenu, Upload } from '@sim/emcn'
import type { MoveOptionNode } from '@/app/workspace/[workspaceId]/components/folders'
import {
  copyIdAction,
  deleteAction,
  exportAction,
  moveToAction,
  openInNewTabAction,
  pinAction,
  renameAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'

interface TableContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  onClose: () => void
  onOpenInNewTab?: () => void
  onCopyId?: () => void
  onTogglePin?: () => void
  /** Pin state of the right-clicked table, driving the Pin/Unpin label. */
  pinned?: boolean
  onDelete?: () => void
  onRename?: () => void
  onImportCsv?: () => void
  onExportCsv?: () => void
  /** Files the table under another folder; the value is a folder id or the root sentinel. */
  onMove?: (optionValue: string) => void
  moveOptions?: MoveOptionNode[]
  /** Set while the connection pauses editing: the edit commands stay, disabled with this reason. */
  editPausedReason?: string
  selectedCount: number
}

export function TableContextMenu({
  isOpen,
  position,
  onClose,
  onOpenInNewTab,
  onCopyId,
  onTogglePin,
  pinned = false,
  onDelete,
  onRename,
  onImportCsv,
  onExportCsv,
  onMove,
  moveOptions,
  editPausedReason,
  selectedCount,
}: TableContextMenuProps) {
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
        single &&
          onImportCsv && {
            id: 'import',
            label: 'Import CSV',
            icon: Upload,
            onSelect: onImportCsv,
            ...paused,
          },
        single && onExportCsv && exportAction(onExportCsv, { label: 'Export CSV' }),
        single && onRename && renameAction(onRename, paused),
        moveToAction(moveOptions, onMove, { count: selectedCount, ...paused }),
        onDelete && deleteAction(onDelete, { count: selectedCount, ...paused }),
      ]}
    />
  )
}
