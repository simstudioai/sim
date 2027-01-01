'use client'

import { memo } from 'react'
import { ChipConfirmModal } from '@sim/emcn'

interface DeleteKnowledgeBaseModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /**
   * Callback when delete is confirmed. Return the delete's promise and the
   * modal tracks pending, closes on success, and shows a failure inline.
   */
  onConfirm: () => unknown
  /**
   * Name of the knowledge base being deleted
   */
  knowledgeBaseName?: string
}

/**
 * Delete confirmation modal for knowledge base items.
 * Displays a warning message and confirmation buttons.
 */
export const DeleteKnowledgeBaseModal = memo(function DeleteKnowledgeBaseModal({
  open,
  onOpenChange,
  onConfirm,
  knowledgeBaseName,
}: DeleteKnowledgeBaseModalProps) {
  return (
    <ChipConfirmModal
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete ${knowledgeBaseName ?? 'knowledge base'}`}
      text='Its documents are deleted too. You can restore it from Recently deleted in Settings'
      confirm={{
        label: 'Delete',
        onClick: onConfirm,
        pendingLabel: 'Deleting…',
      }}
    />
  )
})
