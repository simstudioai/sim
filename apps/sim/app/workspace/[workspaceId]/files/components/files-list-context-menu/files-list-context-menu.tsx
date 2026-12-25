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
  /** Set while the connection pauses editing: every item stays, disabled with this reason. */
  editPausedReason?: string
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
  editPausedReason,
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
          disabled: Boolean(editPausedReason) || disableUpload,
          disabledReason: editPausedReason,
          onSelect: onUploadFile,
        },
        onCreateFolder && {
          label: 'New folder',
          icon: FolderPlus,
          disabled: Boolean(editPausedReason) || disableCreateFolder,
          disabledReason: editPausedReason,
          onSelect: onCreateFolder,
        },
        onCreateFile && {
          label: 'New file',
          icon: Plus,
          disabled: Boolean(editPausedReason) || disableCreate,
          disabledReason: editPausedReason,
          onSelect: onCreateFile,
        },
      ]}
    />
  )
})
