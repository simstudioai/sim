'use client'

import { memo } from 'react'
import { ChipConfirmModal } from '@sim/emcn'

interface DeleteConfirmModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  fileName?: string
  fileCount: number
  folderCount: number
  onDelete: () => Promise<void>
}

export const DeleteConfirmModal = memo(function DeleteConfirmModal({
  open,
  onOpenChange,
  fileName,
  fileCount,
  folderCount,
  onDelete,
}: DeleteConfirmModalProps) {
  const totalCount = fileCount + folderCount
  const hasFolders = folderCount > 0
  const title = totalCount > 1 ? 'Delete selected' : hasFolders ? 'Delete folder' : 'Delete file'
  const subject = fileName
    ? { text: fileName, bold: true }
    : { text: `${totalCount} item${totalCount === 1 ? '' : 's'}`, bold: true }
  const consequence = hasFolders
    ? totalCount > 1
      ? ' and everything inside the selected folders are deleted. You can restore them from Recently deleted in Settings'
      : ' and everything inside it are deleted. You can restore them from Recently deleted in Settings'
    : totalCount > 1
      ? ' are deleted. You can restore them from Recently deleted in Settings'
      : ' is deleted. You can restore it from Recently deleted in Settings'

  return (
    <ChipConfirmModal
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      defaultAction={totalCount === 1 && !hasFolders ? 'confirm' : 'dismiss'}
      text={[subject, consequence]}
      confirm={{
        label: 'Delete',
        onClick: onDelete,
        pendingLabel: 'Deleting…',
      }}
    />
  )
})
