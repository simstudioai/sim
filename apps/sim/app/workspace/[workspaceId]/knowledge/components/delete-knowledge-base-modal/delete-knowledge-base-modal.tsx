'use client'

import { memo } from 'react'
import { ChipConfirmModal } from '@sim/emcn'

interface DeleteKnowledgeBaseModalProps {
  /**
   * Whether the modal is open
   */
  isOpen: boolean
  /**
   * Callback when modal should close
   */
  onClose: () => void
  /**
   * Callback when delete is confirmed
   */
  onConfirm: () => void
  /**
   * Whether the delete operation is in progress
   */
  isDeleting: boolean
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
  isOpen,
  onClose,
  onConfirm,
  isDeleting,
  knowledgeBaseName,
}: DeleteKnowledgeBaseModalProps) {
  return (
    <ChipConfirmModal
      open={isOpen}
      onOpenChange={onClose}
      srTitle='Delete knowledge base'
      title='Delete knowledge base'
      defaultAction='dismiss'
      text={
        knowledgeBaseName
          ? [
              'Delete ',
              { text: knowledgeBaseName, bold: true },
              '? ',
              {
                text: 'All of its documents will be removed.',
                error: true,
              },
              ' You can restore it from Recently Deleted in Settings.',
            ]
          : [
              'Delete this knowledge base? ',
              {
                text: 'All of its documents will be removed.',
                error: true,
              },
              ' You can restore it from Recently Deleted in Settings.',
            ]
      }
      confirm={{
        label: 'Delete',
        onClick: onConfirm,
        pending: isDeleting,
        pendingLabel: 'Deleting...',
      }}
    />
  )
})
