'use client'

import { PositionedMenu, Upload } from '@sim/emcn'
import { FolderPlus, Plus } from '@sim/emcn/icons'

interface TablesListContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  onClose: () => void
  onCreateTable?: () => void
  onCreateFolder?: () => void
  onUploadCsv?: () => void
  disableCreate?: boolean
  disableCreateFolder?: boolean
  disableUpload?: boolean
  /** Set while the connection pauses editing: every item stays, disabled with this reason. */
  editPausedReason?: string
}

export function TablesListContextMenu({
  isOpen,
  position,
  onClose,
  onCreateTable,
  onCreateFolder,
  onUploadCsv,
  disableCreate = false,
  disableCreateFolder = false,
  disableUpload = false,
  editPausedReason,
}: TablesListContextMenuProps) {
  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      actions={() => [
        onUploadCsv && {
          label: 'Import CSV',
          icon: Upload,
          disabled: Boolean(editPausedReason) || disableUpload,
          disabledReason: editPausedReason,
          onSelect: onUploadCsv,
        },
        onCreateFolder && {
          label: 'New folder',
          icon: FolderPlus,
          disabled: Boolean(editPausedReason) || disableCreateFolder,
          disabledReason: editPausedReason,
          onSelect: onCreateFolder,
        },
        onCreateTable && {
          label: 'New table',
          icon: Plus,
          disabled: Boolean(editPausedReason) || disableCreate,
          disabledReason: editPausedReason,
          onSelect: onCreateTable,
        },
      ]}
    />
  )
}
