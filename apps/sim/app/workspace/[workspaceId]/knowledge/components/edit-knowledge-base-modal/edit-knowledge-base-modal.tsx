'use client'

import { memo, useRef, useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  toast,
} from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { KNOWLEDGE_BASE_DESCRIPTION_MAX_LENGTH } from '@/lib/knowledge/constants'
import type { ChunkingConfig } from '@/lib/knowledge/types'

const logger = createLogger('EditKnowledgeBaseModal')

interface EditKnowledgeBaseModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  knowledgeBaseId: string
  initialName: string
  initialDescription: string
  chunkingConfig?: ChunkingConfig
  onSave: (id: string, name: string, description: string) => Promise<void>
}

/**
 * Modal for editing knowledge base name and description
 */
export const EditKnowledgeBaseModal = memo(function EditKnowledgeBaseModal({
  open,
  onOpenChange,
  knowledgeBaseId,
  initialName,
  initialDescription,
  chunkingConfig,
  onSave,
}: EditKnowledgeBaseModalProps) {
  const [name, setName] = useState(initialName)
  const [description, setDescription] = useState(initialDescription)
  const [nameError, setNameError] = useState<string | null>(null)
  const [descriptionError, setDescriptionError] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /**
   * Seed the fields only on the closed → open transition (render-phase reset),
   * so a prop change while the modal is open never clobbers in-progress edits.
   */
  const prevOpenRef = useRef(open)
  if (prevOpenRef.current !== open) {
    prevOpenRef.current = open
    if (open) {
      setName(initialName)
      setDescription(initialDescription)
      setNameError(null)
      setDescriptionError(null)
      setError(null)
    }
  }

  const validate = (): string | null => {
    let firstError: string | null = null

    if (!name.trim()) {
      setNameError('Name is required')
      firstError ??= 'Name is required'
    } else if (name.trim().length > 100) {
      setNameError('Name must be less than 100 characters')
      firstError ??= 'Name must be less than 100 characters'
    } else {
      setNameError(null)
    }

    if (description.length > KNOWLEDGE_BASE_DESCRIPTION_MAX_LENGTH) {
      const message = `Description must be ${KNOWLEDGE_BASE_DESCRIPTION_MAX_LENGTH} characters or less`
      setDescriptionError(message)
      firstError ??= message
    } else {
      setDescriptionError(null)
    }

    return firstError
  }

  const handleSubmit = async () => {
    const validationError = validate()
    if (validationError) {
      toast.error(validationError)
      return
    }

    setIsSubmitting(true)
    setError(null)

    try {
      await onSave(knowledgeBaseId, name.trim(), description.trim())
      onOpenChange(false)
    } catch (err) {
      logger.error('Error updating knowledge base:', err)
      setError(getErrorMessage(err, "Couldn't save knowledge base. Try again."))
    } finally {
      setIsSubmitting(false)
    }
  }

  const isValid = name.trim().length > 0
  const isDirty = name !== initialName || description !== initialDescription

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle='Edit knowledge base'>
      <ChipModalHeader onClose={() => onOpenChange(false)}>Edit knowledge base</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='input'
          title='Name'
          value={name}
          onChange={setName}
          required
          error={nameError ?? undefined}
          autoComplete='off'
        />
        <ChipModalField
          type='textarea'
          title='Description'
          value={description}
          onChange={setDescription}
          rows={4}
          error={descriptionError ?? undefined}
        />
        {chunkingConfig && (
          <ChipModalField type='custom' title='Chunking'>
            <div className='grid grid-cols-3 gap-2'>
              {(
                [
                  ['Max size', chunkingConfig.maxSize, 'token'],
                  ['Min size', chunkingConfig.minSize, 'char'],
                  ['Overlap', chunkingConfig.overlap, 'token'],
                ] as const
              ).map(([label, value, unit]) => (
                <div
                  key={label}
                  className='rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2'
                >
                  <p className='text-caption text-[var(--text-muted)]'>{label}</p>
                  <p className='text-sm text-[var(--text-primary)]'>
                    {value.toLocaleString()}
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
          disabled: !isValid || !isDirty || isSubmitting,
        }}
      />
    </ChipModal>
  )
})
