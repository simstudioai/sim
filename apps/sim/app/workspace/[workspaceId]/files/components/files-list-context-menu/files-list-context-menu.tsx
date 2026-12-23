'use client'

import { memo } from 'react'
import { PositionedMenu } from '@sim/emcn'
import { FolderPlus, Plus, Upload } from '@sim/emcn/icons'

interface FilesListContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  onClose: () => void
  onCreateFile?: () => void
  onCreateFolder?: () => void
  onUploadFile?: () => void
  disableCreate?: boolean
  disableCreateFolder?: boolean
  disableUpload?: boolean
}

export const FilesListContextMenu = memo(function FilesListContextMenu({
  isOpen,
  position,
  onClose,
  onCreateFile,
  onCreateFolder,
  onUploadFile,
  disableCreate = false,
  disableCreateFolder = false,
  disableUpload = false,
}: FilesListContextMenuProps) {
  return (
    <PositionedMenu
      open={isOpen}
      position={position}
      onClose={onClose}
      actions={() => [
        onUploadFile && {
          label: 'Upload',
          icon: Upload,
          disabled: disableUpload,
          onSelect: onUploadFile,
        },
        onCreateFolder && {
          label: 'New folder',
          icon: FolderPlus,
          disabled: disableCreateFolder,
          onSelect: onCreateFolder,
        },
        onCreateFile && {
          label: 'New file',
          icon: Plus,
          disabled: disableCreate,
          onSelect: onCreateFile,
        },
      ]}
    />
  )
})
