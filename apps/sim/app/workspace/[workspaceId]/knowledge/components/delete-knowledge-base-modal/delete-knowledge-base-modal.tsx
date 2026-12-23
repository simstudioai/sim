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
   * Callback when delete is confirmed. Return the delete's promise and the
   * modal tracks pending, closes on success, and shows a failure inline.
   */
  onConfirm: () => unknown
  /**
   * Whether a delete the caller tracks itself is in progress
   */
  isDeleting?: boolean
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
      title='Delete knowledge base'
      defaultAction='dismiss'
      text={[
        ...(knowledgeBaseName
          ? ['Every document in ', { text: knowledgeBaseName, bold: true }]
          : ['Every document']),
        ' is deleted. You can restore it from Recently deleted in Settings',
      ]}
      confirm={{
        label: 'Delete',
        onClick: onConfirm,
        pending: isDeleting,
        pendingLabel: 'Deleting…',
      }}
    />
  )
})
