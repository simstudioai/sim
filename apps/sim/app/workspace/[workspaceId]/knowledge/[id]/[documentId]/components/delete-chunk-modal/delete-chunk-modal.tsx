'use client'

import { ChipConfirmModal } from '@sim/emcn'
import type { ChunkData } from '@/lib/knowledge/types'
import { useDeleteChunk } from '@/hooks/queries/kb/knowledge'

interface DeleteChunkModalProps {
  chunk: ChunkData | null
  knowledgeBaseId: string
  documentId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function DeleteChunkModal({
  chunk,
  knowledgeBaseId,
  documentId,
  open,
  onOpenChange,
}: DeleteChunkModalProps) {
  const deleteChunk = useDeleteChunk()

  if (!chunk) return null

  return (
    <ChipConfirmModal
      open={open}
      onOpenChange={onOpenChange}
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
