'use client'

import { ChipConfirmModal } from '@sim/emcn'
import type { ChunkData } from '@/lib/knowledge/types'
import { useDeleteChunk } from '@/hooks/queries/kb/knowledge'

interface DeleteChunkModalProps {
  chunk: ChunkData | null
  knowledgeBaseId: string
  documentId: string
  isOpen: boolean
  onClose: () => void
}

export function DeleteChunkModal({
  chunk,
  knowledgeBaseId,
  documentId,
  isOpen,
  onClose,
}: DeleteChunkModalProps) {
  const deleteChunk = useDeleteChunk()

  if (!chunk) return null

  return (
    <ChipConfirmModal
      open={isOpen}
      onOpenChange={(open) => !open && onClose()}
      title={`Delete chunk #${chunk.chunkIndex}`}
      text='This cannot be undone'
      confirm={{
        label: 'Delete',
        onClick: () => deleteChunk.mutateAsync({ knowledgeBaseId, documentId, chunkId: chunk.id }),
        pendingLabel: 'Deleting…',
      }}
    />
  )
}
