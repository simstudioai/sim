'use client'

import type React from 'react'
import { Fragment, useCallback, useEffect, useState } from 'react'
import {
  activityListClass,
  ActivityRow,
  Badge,
  Chip,
  ChipCombobox,
  ChipConfirmModal,
  ChipDatePicker,
  ChipDropdown,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  RowActionsMenu,
} from '@sim/emcn'
import { Plus, Trash } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { formatDate } from '@sim/utils/formatting'
import {
  ALL_TAG_SLOTS,
  type AllTagSlot,
  FIELD_TYPE_LABELS,
  KNOWLEDGE_TAG_DISPLAY_NAME_MAX_LENGTH,
  MAX_TAG_SLOTS,
} from '@/lib/knowledge/constants'
import type { DocumentTag } from '@/lib/knowledge/tags/types'
import type { DocumentData } from '@/lib/knowledge/types'
import {
  type TagDefinition,
  useKnowledgeBaseTagDefinitions,
} from '@/hooks/kb/use-knowledge-base-tag-definitions'
import { type TagDefinitionInput, useTagDefinitions } from '@/hooks/kb/use-tag-definitions'
import { useNextAvailableSlotMutation, useUpdateDocumentTags } from '@/hooks/queries/kb/knowledge'

/** The Value dropdown's trigger id, so its name keeps the selected value after the title. */
const TAG_VALUE_TRIGGER_ID = 'document-tag-value-trigger'

const logger = createLogger('DocumentTagsModal')

/**
 * Gets the appropriate value when changing field types.
 * Clears value when type changes to allow placeholder to show.
 */
function getValueForFieldType(
  newFieldType: string,
  currentFieldType: string,
  currentValue: string
): string {
  return newFieldType === currentFieldType ? currentValue : ''
}

/** Format value for display based on field type */
function formatValueForDisplay(value: string, fieldType: string): string {
  if (!value) return ''
  switch (fieldType) {
    case 'boolean':
      return value === 'true' ? 'True' : 'False'
    case 'date':
      try {
        const date = new Date(value)
        if (Number.isNaN(date.getTime())) return value
        if (typeof value === 'string' && (value.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(value))) {
          return formatDate(new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
        }
        return formatDate(date)
      } catch {
        return value
      }
    default:
      return value
  }
}

interface DocumentTagsModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  knowledgeBaseId: string
  documentId: string
  documentData: DocumentData | null
  onDocumentUpdate?: (updates: Record<string, string>) => void
}

export function DocumentTagsModal({
  open,
  onOpenChange,
  knowledgeBaseId,
  documentId,
  documentData,
  onDocumentUpdate,
}: DocumentTagsModalProps) {
  const documentTagHook = useTagDefinitions(knowledgeBaseId, documentId)
  const kbTagHook = useKnowledgeBaseTagDefinitions(knowledgeBaseId)
  const { mutateAsync: getServerNextSlot } = useNextAvailableSlotMutation()
  const { mutateAsync: updateDocumentTags, isPending: isUpdatingTags } = useUpdateDocumentTags()

  const { saveTagDefinitions, tagDefinitions, fetchTagDefinitions } = documentTagHook
  const { tagDefinitions: kbTagDefinitions, fetchTagDefinitions: refreshTagDefinitions } = kbTagHook

  const [documentTags, setDocumentTags] = useState<DocumentTag[]>([])
  const [editingTagIndex, setEditingTagIndex] = useState<number | null>(null)
  const [removingTagSlot, setRemovingTagSlot] = useState<string | null>(null)
  const [isCreatingTag, setIsCreatingTag] = useState(false)
  const [isSavingTag, setIsSavingTag] = useState(false)
  const [editTagForm, setEditTagForm] = useState({
    displayName: '',
    fieldType: 'text',
    value: '',
  })

  const buildDocumentTags = useCallback((docData: DocumentData, definitions: TagDefinition[]) => {
    const tags: DocumentTag[] = []

    ALL_TAG_SLOTS.forEach((slot) => {
      const rawValue = docData[slot]
      const definition = definitions.find((def) => def.tagSlot === slot)

      if (rawValue !== null && rawValue !== undefined && definition) {
        const stringValue = String(rawValue).trim()
        if (stringValue) {
          tags.push({
            slot,
            displayName: definition.displayName,
            fieldType: definition.fieldType,
            value: stringValue,
          })
        }
      }
    })

    return tags
  }, [])

  const handleTagsChange = useCallback((newTags: DocumentTag[]) => {
    setDocumentTags(newTags)
  }, [])

  const handleSaveDocumentTags = useCallback(
    async (tagsToSave: DocumentTag[]) => {
      if (!documentData) return

      const tagData: Record<string, string> = {}

      ALL_TAG_SLOTS.forEach((slot) => {
        const tag = tagsToSave.find((t) => t.slot === slot)
        if (tag?.value.trim()) {
          tagData[slot] = tag.value.trim()
        } else {
          tagData[slot] = ''
        }
      })

      await updateDocumentTags({
        knowledgeBaseId,
        documentId,
        tags: tagData,
      })

      onDocumentUpdate?.(tagData)
      await fetchTagDefinitions()
    },
    [
      documentData,
      knowledgeBaseId,
      documentId,
      updateDocumentTags,
      fetchTagDefinitions,
      onDocumentUpdate,
    ]
  )

  const handleRemoveTag = async (slot: string) => {
    const updatedTags = documentTags.filter((tag) => tag.slot !== slot)
    handleTagsChange(updatedTags)

    try {
      await handleSaveDocumentTags(updatedTags)
    } catch (error) {
      logger.error('Error removing tag:', error)
    }
  }

  const startEditingTag = (index: number) => {
    const tag = documentTags[index]
    setEditingTagIndex(index)
    setEditTagForm({
      displayName: tag.displayName,
      fieldType: tag.fieldType,
      value: tag.value,
    })
    setIsCreatingTag(false)
  }

  const openTagCreator = () => {
    setEditingTagIndex(null)
    setEditTagForm({
      displayName: '',
      fieldType: 'text',
      value: '',
    })
    setIsCreatingTag(true)
  }

  const cancelEditingTag = () => {
    setEditTagForm({
      displayName: '',
      fieldType: 'text',
      value: '',
    })
    setEditingTagIndex(null)
    setIsCreatingTag(false)
  }

  const hasTagNameConflict = (name: string) => {
    if (!name.trim()) return false

    return documentTags.some((tag, index) => {
      if (editingTagIndex !== null && index === editingTagIndex) {
        return false
      }
      return tag.displayName.toLowerCase() === name.trim().toLowerCase()
    })
  }

  const availableDefinitions = kbTagDefinitions.filter((def) => {
    return !documentTags.some(
      (tag) => tag.displayName.toLowerCase() === def.displayName.toLowerCase()
    )
  })

  const tagNameOptions = availableDefinitions.map((def) => ({
    label: def.displayName,
    value: def.displayName,
  }))

  const saveDocumentTag = async () => {
    if (!editTagForm.displayName.trim() || !editTagForm.value.trim()) return

    const formData = { ...editTagForm }
    const currentEditingIndex = editingTagIndex
    const originalTag = currentEditingIndex !== null ? documentTags[currentEditingIndex] : null
    setEditingTagIndex(null)
    setIsCreatingTag(false)
    setIsSavingTag(true)

    try {
      let targetSlot: string

      if (currentEditingIndex !== null && originalTag) {
        targetSlot = originalTag.slot
      } else {
        const existingDefinition = kbTagDefinitions.find(
          (def) => def.displayName.toLowerCase() === formData.displayName.toLowerCase()
        )

        if (existingDefinition) {
          targetSlot = existingDefinition.tagSlot
        } else {
          targetSlot = await getServerNextSlot({
            knowledgeBaseId,
            fieldType: formData.fieldType,
          })
        }
      }

      let updatedTags: DocumentTag[]
      if (currentEditingIndex !== null) {
        updatedTags = [...documentTags]
        updatedTags[currentEditingIndex] = {
          ...updatedTags[currentEditingIndex],
          displayName: formData.displayName,
          fieldType: formData.fieldType,
          value: formData.value,
        }
      } else {
        const newTag: DocumentTag = {
          slot: targetSlot,
          displayName: formData.displayName,
          fieldType: formData.fieldType,
          value: formData.value,
        }
        updatedTags = [...documentTags, newTag]
      }

      handleTagsChange(updatedTags)

      if (currentEditingIndex !== null && originalTag) {
        const currentDefinition = kbTagDefinitions.find(
          (def) => def.displayName.toLowerCase() === originalTag.displayName.toLowerCase()
        )

        if (currentDefinition) {
          const updatedDefinition: TagDefinitionInput = {
            displayName: formData.displayName,
            fieldType: currentDefinition.fieldType,
            tagSlot: currentDefinition.tagSlot,
            _originalDisplayName: originalTag.displayName,
          }

          if (saveTagDefinitions) {
            await saveTagDefinitions([updatedDefinition])
          }
          await refreshTagDefinitions()
        }
      } else {
        const existingDefinition = kbTagDefinitions.find(
          (def) => def.displayName.toLowerCase() === formData.displayName.toLowerCase()
        )

        if (!existingDefinition) {
          const newDefinition: TagDefinitionInput = {
            displayName: formData.displayName,
            fieldType: formData.fieldType,
            tagSlot: targetSlot as AllTagSlot,
          }

          if (saveTagDefinitions) {
            await saveTagDefinitions([newDefinition])
          }
          await refreshTagDefinitions()
        }
      }

      await handleSaveDocumentTags(updatedTags)

      setEditTagForm({
        displayName: '',
        fieldType: 'text',
        value: '',
      })
    } catch (error) {
      logger.error('Error saving tag:', error)
    } finally {
      setIsSavingTag(false)
    }
  }

  const isTagEditing = editingTagIndex !== null || isCreatingTag
  const tagNameConflict = hasTagNameConflict(editTagForm.displayName)

  const hasTagChanges = () => {
    if (editingTagIndex === null) return true

    const originalTag = documentTags[editingTagIndex]
    if (!originalTag) return true

    return (
      originalTag.displayName !== editTagForm.displayName ||
      originalTag.value !== editTagForm.value ||
      originalTag.fieldType !== editTagForm.fieldType
    )
  }

  const canSaveTag =
    editTagForm.displayName.trim() &&
    editTagForm.value.trim() &&
    !tagNameConflict &&
    hasTagChanges()

  const canAddNewTag = kbTagDefinitions.length < MAX_TAG_SLOTS || availableDefinitions.length > 0

  useEffect(() => {
    if (documentData && tagDefinitions && !isSavingTag) {
      const rebuiltTags = buildDocumentTags(documentData, tagDefinitions)
      setDocumentTags(rebuiltTags)
    }
  }, [documentData, tagDefinitions, buildDocumentTags, isSavingTag])

  const handleClose = (openState: boolean) => {
    if (!openState) {
      setIsCreatingTag(false)
      setEditingTagIndex(null)
      setEditTagForm({
        displayName: '',
        fieldType: 'text',
        value: '',
      })
    }
    onOpenChange(openState)
  }

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && canSaveTag) {
      e.preventDefault()
      saveDocumentTag()
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      cancelEditingTag()
    }
  }

  const handleTagNameSelect = (value: string) => {
    const def = kbTagDefinitions.find((d) => d.displayName.toLowerCase() === value.toLowerCase())
    const newFieldType = def?.fieldType || 'text'
    setEditTagForm({
      ...editTagForm,
      displayName: value,
      fieldType: newFieldType,
      value: getValueForFieldType(newFieldType, editTagForm.fieldType, editTagForm.value),
    })
  }

  const tagLimitReached =
    kbTagDefinitions.length >= MAX_TAG_SLOTS &&
    !kbTagDefinitions.find(
      (def) => def.displayName.toLowerCase() === editTagForm.displayName.toLowerCase()
    )

  /** The one tag form, for editing a row in place and for adding a tag. */
  const renderTagEditor = (mode: 'edit' | 'create') => {
    const creating = mode === 'create'
    return (
      <li className='flex flex-col gap-3 py-2'>
        <ChipModalField
          type='custom'
          title='Tag name'
          flush
          error={tagNameConflict ? 'A tag with this name already exists' : undefined}
        >
          {(aria) =>
            availableDefinitions.length > 0 ? (
              <ChipCombobox
                {...aria}
                options={tagNameOptions}
                value={editTagForm.displayName}
                selectedValue={editTagForm.displayName}
                onChange={handleTagNameSelect}
                editable={true}
              />
            ) : (
              <ChipInput
                {...aria}
                value={editTagForm.displayName}
                onChange={(e) => setEditTagForm({ ...editTagForm, displayName: e.target.value })}
                maxLength={KNOWLEDGE_TAG_DISPLAY_NAME_MAX_LENGTH}
                error={tagNameConflict}
                onKeyDown={handleEditorKeyDown}
              />
            )
          }
        </ChipModalField>

        <ChipModalField type='custom' title='Value' flush>
          {(aria) =>
            editTagForm.fieldType === 'boolean' ? (
              <ChipDropdown
                {...aria}
                id={TAG_VALUE_TRIGGER_ID}
                aria-labelledby={`${aria['aria-labelledby']} ${TAG_VALUE_TRIGGER_ID}`}
                options={[
                  { label: 'True', value: 'true' },
                  { label: 'False', value: 'false' },
                ]}
                value={editTagForm.value}
                align='start'
                fullWidth
                onChange={(value) => setEditTagForm({ ...editTagForm, value })}
                placeholder='Select value'
              />
            ) : editTagForm.fieldType === 'number' ? (
              <ChipInput
                {...aria}
                value={editTagForm.value}
                onChange={(e) => {
                  const val = e.target.value
                  // Allow empty, digits, decimal point, and negative sign
                  if (val === '' || /^-?\d*\.?\d*$/.test(val)) {
                    setEditTagForm({ ...editTagForm, value: val })
                  }
                }}
                inputMode='decimal'
                onKeyDown={handleEditorKeyDown}
              />
            ) : editTagForm.fieldType === 'date' ? (
              <ChipDatePicker
                value={editTagForm.value || undefined}
                onChange={(value) => setEditTagForm({ ...editTagForm, value })}
                placeholder='Select date'
                fullWidth
              />
            ) : (
              <ChipInput
                {...aria}
                value={editTagForm.value}
                onChange={(e) => setEditTagForm({ ...editTagForm, value: e.target.value })}
                onKeyDown={handleEditorKeyDown}
              />
            )
          }
        </ChipModalField>

        {creating && tagLimitReached && (
          <Badge variant='amber' dot className='max-w-full'>
            Tag limit reached. You can only use existing tags.
          </Badge>
        )}

        <div className='flex justify-end gap-2'>
          {(!creating || documentTags.length > 0) && <Chip onClick={cancelEditingTag}>Cancel</Chip>}
          <Chip
            variant='primary'
            onClick={saveDocumentTag}
            disabled={!canSaveTag || (creating && (isSavingTag || tagLimitReached))}
          >
            {creating ? (isSavingTag ? 'Adding…' : 'Add tag') : 'Save'}
          </Chip>
        </div>
      </li>
    )
  }

  const removingTag = documentTags.find((tag) => tag.slot === removingTagSlot)

  return (
    <>
      <ChipModal open={open} onOpenChange={handleClose} srTitle='Document tags' size='sm'>
        <ChipModalHeader onClose={() => handleClose(false)}>Document tags</ChipModalHeader>

        <ChipModalBody>
          <ChipModalField type='custom' title='Tags' submitOnEnter={false}>
            <ul className={activityListClass}>
              {documentTags.map((tag, index) =>
                editingTagIndex === index ? (
                  <Fragment key={tag.displayName}>{renderTagEditor('edit')}</Fragment>
                ) : (
                  <ActivityRow
                    key={tag.displayName}
                    onOpen={() => startEditingTag(index)}
                    aria-label={`Edit ${tag.displayName}`}
                    density='compact'
                    title={tag.displayName}
                    textMetadata={
                      <span className='flex min-w-0 items-center gap-2'>
                        <Badge>{FIELD_TYPE_LABELS[tag.fieldType] || tag.fieldType}</Badge>
                        <span className='truncate'>
                          {formatValueForDisplay(tag.value, tag.fieldType)}
                        </span>
                      </span>
                    }
                    actions={
                      <RowActionsMenu
                        label={`Actions for ${tag.displayName}`}
                        actions={[
                          {
                            label: 'Remove',
                            icon: Trash,
                            destructive: true,
                            onSelect: () => setRemovingTagSlot(tag.slot),
                          },
                        ]}
                      />
                    }
                  />
                )
              )}

              {(isCreatingTag || documentTags.length === 0) &&
                editingTagIndex === null &&
                renderTagEditor('create')}
            </ul>

            {documentTags.length > 0 && !isTagEditing && (
              <Chip
                className='mt-2'
                leftIcon={Plus}
                onClick={openTagCreator}
                disabled={!canAddNewTag}
              >
                Add tag
              </Chip>
            )}
          </ChipModalField>
        </ChipModalBody>

        <ChipModalFooter
          hideCancel
          defaultAction='none'
          primaryAction={{ label: 'Done', onClick: () => handleClose(false) }}
        />
      </ChipModal>
      <ChipConfirmModal
        open={removingTag !== undefined}
        onOpenChange={(openState) => {
          if (!openState) setRemovingTagSlot(null)
        }}
        title='Remove tag'
        defaultAction='dismiss'
        confirm={{
          label: 'Remove',
          onClick: () => removingTag && handleRemoveTag(removingTag.slot),
          pending: isUpdatingTags,
          pendingLabel: 'Removing…',
        }}
      />
    </>
  )
}
