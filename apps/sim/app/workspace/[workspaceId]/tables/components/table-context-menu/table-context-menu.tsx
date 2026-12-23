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
  selectedCount,
}: TableContextMenuProps) {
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
        single &&
          onImportCsv && {
            id: 'import',
            label: 'Import CSV',
            icon: Upload,
            onSelect: onImportCsv,
          },
        single && onExportCsv && exportAction(onExportCsv, { label: 'Export CSV' }),
        single && onRename && renameAction(onRename),
        moveToAction(moveOptions, onMove, { count: selectedCount }),
        onDelete && deleteAction(onDelete, { count: selectedCount }),
      ]}
    />
  )
}
