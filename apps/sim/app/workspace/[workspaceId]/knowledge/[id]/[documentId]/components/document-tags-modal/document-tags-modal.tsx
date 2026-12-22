'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  Badge,
  Button,
  ChipCombobox,
  ChipDatePicker,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  handleKeyboardActivation,
  Label,
  Skeleton,
} from '@sim/emcn'
import { Trash } from '@sim/emcn/icons'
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
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import {
  type TagDefinition,
  useKnowledgeBaseTagDefinitions,
} from '@/hooks/kb/use-knowledge-base-tag-definitions'
import { type TagDefinitionInput, useTagDefinitions } from '@/hooks/kb/use-tag-definitions'
import { useNextAvailableSlotMutation, useUpdateDocumentTags } from '@/hooks/queries/kb/knowledge'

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
  const { mutateAsync: updateDocumentTags } = useUpdateDocumentTags()

  const { saveTagDefinitions, tagDefinitions, fetchTagDefinitions } = documentTagHook
  const { tagDefinitions: kbTagDefinitions, fetchTagDefinitions: refreshTagDefinitions } = kbTagHook

  /** Matching a tag to its definition, and offering names not yet used, needs both lists. */
  const tagsLoaded = documentTagHook.isLoaded && kbTagHook.isLoaded
  const tagsFailed = documentTagHook.isLoadingError || kbTagHook.isLoadingError

  const retryFailedReads = () => {
    if (documentTagHook.isLoadingError) void documentTagHook.refetch()
    if (kbTagHook.isLoadingError) void kbTagHook.refetch()
  }

  const [documentTags, setDocumentTags] = useState<DocumentTag[]>([])
  const [editingTagIndex, setEditingTagIndex] = useState<number | null>(null)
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

  /** Sends only the changed slot, so a tag missing from a stale list is never cleared. */
  const saveTagValue = async (slot: string, value: string) => {
    if (!documentData) return

    const tagData = { [slot]: value.trim() }
    await updateDocumentTags({ knowledgeBaseId, documentId, tags: tagData })

    onDocumentUpdate?.(tagData)
    await fetchTagDefinitions()
  }

  const handleRemoveTag = async (index: number) => {
    const { slot } = documentTags[index]
    handleTagsChange(documentTags.filter((_, i) => i !== index))

    try {
      await saveTagValue(slot, '')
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

      await saveTagValue(targetSlot, formData.value)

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
  const showsNewTagForm =
    tagsLoaded && (isCreatingTag || documentTags.length === 0) && editingTagIndex === null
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
    tagsLoaded &&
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

  return (
    <ChipModal open={open} onOpenChange={handleClose} srTitle='Document tags' size='sm'>
      <ChipModalHeader onClose={() => handleClose(false)}>Document tags</ChipModalHeader>

      <ChipModalBody>
        <ChipModalField type='custom' title='Tags' submitOnEnter={false}>
          <div className='space-y-2'>
            {tagsFailed ? (
              <SettingsQueryErrorState
                error={null}
                fallback='Failed to load tags'
                isRetrying={documentTagHook.isFetching || kbTagHook.isFetching}
                onRetry={retryFailedReads}
                variant='inline'
              />
            ) : (
              !tagsLoaded && <Skeleton className='h-10 w-full rounded-lg' />
            )}

            {documentTags.map((tag, index) => (
              <div key={tag.displayName} className='space-y-2'>
                <div
                  role='button'
                  tabIndex={0}
                  className='flex cursor-pointer items-center gap-2 rounded-sm border p-2 hover-hover:bg-[var(--surface-2)]'
                  onClick={() => startEditingTag(index)}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return
                    handleKeyboardActivation(event, () => startEditingTag(index))
                  }}
                >
                  <span className='min-w-0 truncate text-caption text-[var(--text-primary)]'>
                    {tag.displayName}
                  </span>
                  <span className='rounded-[3px] bg-[var(--surface-3)] px-1.5 py-0.5 text-micro text-[var(--text-muted)]'>
                    {FIELD_TYPE_LABELS[tag.fieldType] || tag.fieldType}
                  </span>
                  <div className='mb-[-1.5px] h-[14px] w-[1.25px] shrink-0 rounded-full bg-[var(--border-1)]' />
                  <span className='min-w-0 flex-1 truncate text-caption text-[var(--text-muted)]'>
                    {formatValueForDisplay(tag.value, tag.fieldType)}
                  </span>
                  <div className='flex shrink-0 items-center gap-1'>
                    <Button
                      aria-label='Remove tag'
                      variant='ghost'
                      onClick={(e) => {
                        e.stopPropagation()
                        handleRemoveTag(index)
                      }}
                      className='size-4 p-0 text-[var(--text-muted)] hover-hover:text-[var(--text-error)]'
                    >
                      <Trash className='size-3' />
                    </Button>
                  </div>
                </div>

                {editingTagIndex === index && (
                  <div className='space-y-2 rounded-md border p-3'>
                    <div className='flex flex-col gap-2'>
                      <Label htmlFor={`tagName-${index}`}>Tag name</Label>
                      {availableDefinitions.length > 0 ? (
                        <ChipCombobox
                          id={`tagName-${index}`}
                          options={tagNameOptions}
                          value={editTagForm.displayName}
                          selectedValue={editTagForm.displayName}
                          onChange={(value) => {
                            const def = kbTagDefinitions.find(
                              (d) => d.displayName.toLowerCase() === value.toLowerCase()
                            )
                            const newFieldType = def?.fieldType || 'text'
                            setEditTagForm({
                              ...editTagForm,
                              displayName: value,
                              fieldType: newFieldType,
                              value: getValueForFieldType(
                                newFieldType,
                                editTagForm.fieldType,
                                editTagForm.value
                              ),
                            })
                          }}
                          placeholder='Enter or select tag name'
                          editable={true}
                        />
                      ) : (
                        <ChipInput
                          id={`tagName-${index}`}
                          value={editTagForm.displayName}
                          onChange={(e) =>
                            setEditTagForm({ ...editTagForm, displayName: e.target.value })
                          }
                          placeholder='Enter tag name'
                          maxLength={KNOWLEDGE_TAG_DISPLAY_NAME_MAX_LENGTH}
                          error={tagNameConflict}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && canSaveTag) {
                              e.preventDefault()
                              saveDocumentTag()
                            }
                            if (e.key === 'Escape') {
                              e.preventDefault()
                              cancelEditingTag()
                            }
                          }}
                        />
                      )}
                      {tagNameConflict && (
                        <span className='text-caption text-[var(--text-error)]'>
                          A tag with this name already exists
                        </span>
                      )}
                    </div>

                    <div className='flex flex-col gap-2'>
                      <Label htmlFor={`tagValue-${index}`}>Value</Label>
                      {editTagForm.fieldType === 'boolean' ? (
                        <ChipCombobox
                          id={`tagValue-${index}`}
                          options={[
                            { label: 'True', value: 'true' },
                            { label: 'False', value: 'false' },
                          ]}
                          value={editTagForm.value}
                          selectedValue={editTagForm.value}
                          onChange={(value) => setEditTagForm({ ...editTagForm, value })}
                          placeholder='Select value'
                        />
                      ) : editTagForm.fieldType === 'number' ? (
                        <ChipInput
                          id={`tagValue-${index}`}
                          value={editTagForm.value}
                          onChange={(e) => {
                            const val = e.target.value
                            // Allow empty, digits, decimal point, and negative sign
                            if (val === '' || /^-?\d*\.?\d*$/.test(val)) {
                              setEditTagForm({ ...editTagForm, value: val })
                            }
                          }}
                          placeholder='Enter number'
                          inputMode='decimal'
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && canSaveTag) {
                              e.preventDefault()
                              saveDocumentTag()
                            }
                            if (e.key === 'Escape') {
                              e.preventDefault()
                              cancelEditingTag()
                            }
                          }}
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
                          id={`tagValue-${index}`}
                          value={editTagForm.value}
                          onChange={(e) =>
                            setEditTagForm({ ...editTagForm, value: e.target.value })
                          }
                          placeholder='Enter tag value'
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && canSaveTag) {
                              e.preventDefault()
                              saveDocumentTag()
                            }
                            if (e.key === 'Escape') {
                              e.preventDefault()
                              cancelEditingTag()
                            }
                          }}
                        />
                      )}
                    </div>

                    <div className='flex gap-2'>
                      <Button variant='default' onClick={cancelEditingTag} className='flex-1'>
                        Cancel
                      </Button>
                      <Button
                        variant='primary'
                        onClick={saveDocumentTag}
                        className='flex-1'
                        disabled={!canSaveTag}
                      >
                        Save changes
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ))}

            {documentTags.length > 0 && !isTagEditing && (
              <Button
                variant='default'
                onClick={openTagCreator}
                disabled={!tagsLoaded || !canAddNewTag}
                className='w-full'
              >
                Add tag
              </Button>
            )}

            {showsNewTagForm && (
              <div className='space-y-2 rounded-md border p-3'>
                <div className='flex flex-col gap-2'>
                  <Label htmlFor='newTagName'>Tag name</Label>
                  {tagNameOptions.length > 0 ? (
                    <ChipCombobox
                      id='newTagName'
                      options={tagNameOptions}
                      value={editTagForm.displayName}
                      selectedValue={editTagForm.displayName}
                      onChange={(value) => {
                        const def = kbTagDefinitions.find(
                          (d) => d.displayName.toLowerCase() === value.toLowerCase()
                        )
                        const newFieldType = def?.fieldType || 'text'
                        setEditTagForm({
                          ...editTagForm,
                          displayName: value,
                          fieldType: newFieldType,
                          value: getValueForFieldType(
                            newFieldType,
                            editTagForm.fieldType,
                            editTagForm.value
                          ),
                        })
                      }}
                      placeholder='Enter or select tag name'
                      editable={true}
                    />
                  ) : (
                    <ChipInput
                      id='newTagName'
                      value={editTagForm.displayName}
                      onChange={(e) =>
                        setEditTagForm({ ...editTagForm, displayName: e.target.value })
                      }
                      placeholder='Enter tag name'
                      maxLength={KNOWLEDGE_TAG_DISPLAY_NAME_MAX_LENGTH}
                      error={tagNameConflict}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && canSaveTag) {
                          e.preventDefault()
                          saveDocumentTag()
                        }
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          cancelEditingTag()
                        }
                      }}
                    />
                  )}
                  {tagNameConflict && (
                    <span className='text-caption text-[var(--text-error)]'>
                      A tag with this name already exists
                    </span>
                  )}
                </div>

                <div className='flex flex-col gap-2'>
                  <Label htmlFor='newTagValue'>Value</Label>
                  {editTagForm.fieldType === 'boolean' ? (
                    <ChipCombobox
                      id='newTagValue'
                      options={[
                        { label: 'True', value: 'true' },
                        { label: 'False', value: 'false' },
                      ]}
                      value={editTagForm.value}
                      selectedValue={editTagForm.value}
                      onChange={(value) => setEditTagForm({ ...editTagForm, value })}
                      placeholder='Select value'
                    />
                  ) : editTagForm.fieldType === 'number' ? (
                    <ChipInput
                      id='newTagValue'
                      value={editTagForm.value}
                      onChange={(e) => {
                        const val = e.target.value
                        // Allow empty, digits, decimal point, and negative sign
                        if (val === '' || /^-?\d*\.?\d*$/.test(val)) {
                          setEditTagForm({ ...editTagForm, value: val })
                        }
                      }}
                      placeholder='Enter number'
                      inputMode='decimal'
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && canSaveTag) {
                          e.preventDefault()
                          saveDocumentTag()
                        }
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          cancelEditingTag()
                        }
                      }}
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
                      id='newTagValue'
                      value={editTagForm.value}
                      onChange={(e) => setEditTagForm({ ...editTagForm, value: e.target.value })}
                      placeholder='Enter tag value'
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && canSaveTag) {
                          e.preventDefault()
                          saveDocumentTag()
                        }
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          cancelEditingTag()
                        }
                      }}
                    />
                  )}
                </div>

                {kbTagDefinitions.length >= MAX_TAG_SLOTS &&
                  !kbTagDefinitions.find(
                    (def) => def.displayName.toLowerCase() === editTagForm.displayName.toLowerCase()
                  ) && (
                    <Badge variant='amber' size='lg' dot className='max-w-full'>
                      Tag limit reached. You can only use existing tags.
                    </Badge>
                  )}

                <div className='flex gap-2'>
                  {documentTags.length > 0 && (
                    <Button variant='default' onClick={cancelEditingTag} className='flex-1'>
                      Cancel
                    </Button>
                  )}
                  <Button
                    variant='primary'
                    onClick={saveDocumentTag}
                    className='flex-1'
                    disabled={
                      !canSaveTag ||
                      isSavingTag ||
                      (kbTagDefinitions.length >= MAX_TAG_SLOTS &&
                        !kbTagDefinitions.find(
                          (def) =>
                            def.displayName.toLowerCase() === editTagForm.displayName.toLowerCase()
                        ))
                    }
                  >
                    {isSavingTag ? 'Applying...' : 'Apply tag'}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </ChipModalField>
      </ChipModalBody>

      <ChipModalFooter
        onCancel={() => handleClose(false)}
        defaultAction='none'
        primaryAction={{ label: 'Close', onClick: () => handleClose(false) }}
      />
    </ChipModal>
  )
}
