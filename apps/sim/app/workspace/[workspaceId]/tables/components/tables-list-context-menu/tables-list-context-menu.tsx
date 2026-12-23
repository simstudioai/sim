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
          disabled: disableUpload,
          onSelect: onUploadCsv,
        },
        onCreateFolder && {
          label: 'New folder',
          icon: FolderPlus,
          disabled: disableCreateFolder,
          onSelect: onCreateFolder,
        },
        onCreateTable && {
          label: 'New table',
          icon: Plus,
          disabled: disableCreate,
          onSelect: onCreateTable,
        },
      ]}
    />
  )
}
