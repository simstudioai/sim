'use client'

import { memo } from 'react'
import { ChipConfirmModal } from '@sim/emcn'
import { deleteTitle } from '@/app/workspace/[workspaceId]/components/resource/selection-label'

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
  const nouns = folderCount === 0 ? 'files' : fileCount === 0 ? 'folders' : 'items'
  const title = deleteTitle(totalCount, fileName ?? (hasFolders ? 'folder' : 'file'), nouns)
  const restore = `You can restore ${totalCount === 1 ? 'it' : 'them'} from Recently deleted in Settings`
  const text = hasFolders
    ? `Everything inside ${totalCount === 1 ? 'it' : folderCount === 1 ? 'the selected folder' : 'the selected folders'} is deleted too. ${restore}`
    : restore

  return (
    <ChipConfirmModal
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      defaultAction={totalCount === 1 && !hasFolders ? 'confirm' : 'dismiss'}
      text={text}
      confirm={{
        label: 'Delete',
        onClick: onDelete,
        pendingLabel: 'Deleting…',
      }}
    />
  )
})
