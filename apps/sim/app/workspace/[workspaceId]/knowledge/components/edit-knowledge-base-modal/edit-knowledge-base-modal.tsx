'use client'

import { memo, useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { formatCount } from '@sim/utils/formatting'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { KNOWLEDGE_BASE_DESCRIPTION_MAX_LENGTH } from '@/lib/knowledge/constants'
import type { ChunkingConfig } from '@/lib/knowledge/types'

const logger = createLogger('EditKnowledgeBaseModal')

interface EditKnowledgeBaseModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  knowledgeBaseId: string
  initialDescription: string
  chunkingConfig?: ChunkingConfig
  onSave: (id: string, description: string) => Promise<void>
}

/**
 * Edits a knowledge base's description. The name is renamed inline like every other record.
 */
export const EditKnowledgeBaseModal = memo(function EditKnowledgeBaseModal({
  open,
  onOpenChange,
  knowledgeBaseId,
  initialDescription,
  chunkingConfig,
  onSave,
}: EditKnowledgeBaseModalProps) {
  const [description, setDescription] = useState(initialDescription)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /**
   * Seed the field only on the closed → open transition (render-phase reset),
   * so a prop change while the modal is open never clobbers in-progress edits.
   */
  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (open) {
      setDescription(initialDescription)
      setError(null)
    }
  }

  const descriptionError =
    description.length > KNOWLEDGE_BASE_DESCRIPTION_MAX_LENGTH
      ? `Description must be ${KNOWLEDGE_BASE_DESCRIPTION_MAX_LENGTH} characters or less`
      : undefined

  const handleSubmit = async () => {
    if (descriptionError) return

    setIsSubmitting(true)
    setError(null)

    try {
      await onSave(knowledgeBaseId, description.trim())
      onOpenChange(false)
    } catch (err) {
      logger.error('Error updating knowledge base description:', err)
      setError(getUserFacingErrorMessage(err, "Couldn't save description"))
    } finally {
      setIsSubmitting(false)
    }
  }

  const isDirty = description !== initialDescription

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle='Edit description'>
      <ChipModalHeader onClose={() => onOpenChange(false)}>Edit description</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='textarea'
          title='Description'
          value={description}
          onChange={setDescription}
          rows={4}
          error={descriptionError}
        />
        {chunkingConfig && (
          <ChipModalField type='custom' title='Chunking'>
            <div className='grid grid-cols-3 gap-2'>
              {(
                [
                  ['Min chunk size', chunkingConfig.minSize, 'character'],
                  ['Max chunk size', chunkingConfig.maxSize, 'token'],
                  ['Overlap', chunkingConfig.overlap, 'token'],
                ] as const
              ).map(([label, value, unit]) => (
                <div
                  key={label}
                  className='rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2'
                >
                  <p className='text-caption text-[var(--text-muted)]'>{label}</p>
                  <p className='text-sm text-[var(--text-primary)]'>
                    {formatCount(value)}
                    <span className='ml-0.5 text-caption text-[var(--text-muted)]'>
                      {value === 1 ? unit : `${unit}s`}
                    </span>
                  </p>
                </div>
              ))}
            </div>
          </ChipModalField>
        )}
        <ChipModalError>{error}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={() => onOpenChange(false)}
        cancelDisabled={isSubmitting}
        primaryAction={{
          label: isSubmitting ? 'Saving…' : 'Save',
          onClick: () => void handleSubmit(),
          disabled: !isDirty || Boolean(descriptionError) || isSubmitting,
        }}
      />
    </ChipModal>
  )
})
