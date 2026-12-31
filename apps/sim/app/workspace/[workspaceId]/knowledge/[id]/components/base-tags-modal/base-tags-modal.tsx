'use client'

import { useMemo, useState } from 'react'
import {
  Button,
  ChipCombobox,
  ChipConfirmModal,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  type ComboboxOption,
  handleKeyboardActivation,
  Skeleton,
} from '@sim/emcn'
import { Trash } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getDocumentIcon } from '@/components/icons/document-icons'
import type { TagUsageData } from '@/lib/api/contracts/knowledge'
import {
  FIELD_TYPE_LABELS,
  KNOWLEDGE_TAG_DISPLAY_NAME_MAX_LENGTH,
  SUPPORTED_FIELD_TYPES,
  TAG_SLOT_CONFIG,
} from '@/lib/knowledge/constants'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import {
  type TagDefinition,
  useKnowledgeBaseTagDefinitions,
} from '@/hooks/kb/use-knowledge-base-tag-definitions'
import {
  useCreateTagDefinition,
  useDeleteTagDefinition,
  useTagUsageQuery,
} from '@/hooks/queries/kb/knowledge'

const logger = createLogger('BaseTagsModal')

function formatDocumentCount(count: number): string {
  return `${count} document${count !== 1 ? 's' : ''}`
}

interface DocumentListProps {
  documents: Array<{ id: string; name: string; tagValue: string }>
  totalCount: number
}

function DocumentList({ documents, totalCount }: DocumentListProps) {
  const displayLimit = 5
  const hasMore = totalCount > displayLimit

  return (
    <div className='rounded-sm border'>
      <div className='max-h-[160px] overflow-y-auto'>
        {documents.slice(0, displayLimit).map((doc) => {
          const DocumentIcon = getDocumentIcon('', doc.name)
          return (
            <div key={doc.id} className='flex items-center gap-2 border-b p-2 last:border-b-0'>
              <DocumentIcon className='size-4 shrink-0 text-[var(--text-muted)]' />
              <span className='max-w-[120px] min-w-0 truncate text-caption text-[var(--text-primary)]'>
                {doc.name}
              </span>
              {doc.tagValue && (
                <>
                  <div className='mb-[-1.5px] h-[14px] w-[1.25px] shrink-0 rounded-full bg-[var(--border-1)]' />
                  <span className='min-w-0 flex-1 truncate text-caption text-[var(--text-muted)]'>
                    {doc.tagValue}
                  </span>
                </>
              )}
            </div>
          )
        })}
        {hasMore && (
          <div className='p-2 text-caption text-[var(--text-muted)]'>
            and {totalCount - displayLimit} more documents
          </div>
        )}
      </div>
    </div>
  )
}

interface BaseTagsModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  knowledgeBaseId: string
}

export function BaseTagsModal({ open, onOpenChange, knowledgeBaseId }: BaseTagsModalProps) {
  const {
    tagDefinitions: kbTagDefinitions,
    isLoaded: tagsLoaded,
    isLoadingError: tagsFailed,
    isFetching: isFetchingTags,
    refetch: refetchTags,
  } = useKnowledgeBaseTagDefinitions(knowledgeBaseId)

  const createTagMutation = useCreateTagDefinition()
  const deleteTagMutation = useDeleteTagDefinition()

  const [deleteTagDialogOpen, setDeleteTagDialogOpen] = useState(false)
  const [selectedTag, setSelectedTag] = useState<TagDefinition | null>(null)
  const [viewDocumentsDialogOpen, setViewDocumentsDialogOpen] = useState(false)
  const [isCreatingTag, setIsCreatingTag] = useState(false)
  const [createTagForm, setCreateTagForm] = useState({
    displayName: '',
    fieldType: 'text',
  })

  const {
    data: tagUsageData,
    isError: tagUsageFailed,
    isLoadingError: tagUsageUnread,
    isFetching: isFetchingTagUsage,
    refetch: refetchTagUsage,
  } = useTagUsageQuery(knowledgeBaseId, { enabled: open })

  /** Null while the counts are unread, so they don't show as zero. */
  const getTagUsage = (tagSlot: string): TagUsageData | null => {
    if (!tagUsageData) return null
    return (
      tagUsageData.find((usage) => usage.tagSlot === tagSlot) || {
        tagName: '',
        tagSlot,
        documentCount: 0,
        documents: [],
      }
    )
  }

  const handleDeleteTagClick = async (tag: TagDefinition) => {
    setSelectedTag(tag)
    await refetchTagUsage()
    setDeleteTagDialogOpen(true)
  }

  const handleViewDocuments = async (tag: TagDefinition) => {
    setSelectedTag(tag)
    await refetchTagUsage()
    setViewDocumentsDialogOpen(true)
  }

  const openTagCreator = () => {
    setCreateTagForm({
      displayName: '',
      fieldType: 'text',
    })
    setIsCreatingTag(true)
  }

  const cancelCreatingTag = () => {
    setCreateTagForm({
      displayName: '',
      fieldType: 'text',
    })
    setIsCreatingTag(false)
  }

  const hasTagNameConflict = (name: string) => {
    if (!name.trim()) return false
    return kbTagDefinitions.some(
      (tag) => tag.displayName.toLowerCase() === name.trim().toLowerCase()
    )
  }

  const tagNameConflict =
    isCreatingTag && !createTagMutation.isPending && hasTagNameConflict(createTagForm.displayName)

  const canSaveTag = () => {
    return (
      createTagForm.displayName.trim().length > 0 && !hasTagNameConflict(createTagForm.displayName)
    )
  }

  const getSlotUsageByFieldType = (fieldType: string): { used: number; max: number } => {
    const config = TAG_SLOT_CONFIG[fieldType as keyof typeof TAG_SLOT_CONFIG]
    if (!config) return { used: 0, max: 0 }
    const used = kbTagDefinitions.filter((def) => def.fieldType === fieldType).length
    return { used, max: config.maxSlots }
  }

  const hasAvailableSlots = (fieldType: string): boolean => {
    const { used, max } = getSlotUsageByFieldType(fieldType)
    return used < max
  }

  const fieldTypeOptions: ComboboxOption[] = useMemo(() => {
    return SUPPORTED_FIELD_TYPES.reduce<ComboboxOption[]>((acc, type) => {
      const { used, max } = getSlotUsageByFieldType(type)
      if (used < max) {
        acc.push({ value: type, label: `${FIELD_TYPE_LABELS[type]} (${used}/${max})` })
      }
      return acc
    }, [])
  }, [kbTagDefinitions])

  const saveTagDefinition = async () => {
    if (!canSaveTag()) return

    try {
      if (!hasAvailableSlots(createTagForm.fieldType)) {
        throw new Error(`No available slots for ${createTagForm.fieldType} type`)
      }

      await createTagMutation.mutateAsync({
        knowledgeBaseId,
        displayName: createTagForm.displayName.trim(),
        fieldType: createTagForm.fieldType,
      })

      setCreateTagForm({
        displayName: '',
        fieldType: 'text',
      })
      setIsCreatingTag(false)
    } catch (error) {
      logger.error('Error creating tag definition:', error)
    }
  }

  const closeDeleteTagDialog = () => {
    setDeleteTagDialogOpen(false)
    setSelectedTag(null)
  }

  const confirmDeleteTag = async () => {
    if (!selectedTag) return

    try {
      await deleteTagMutation.mutateAsync({
        knowledgeBaseId,
        tagDefinitionId: selectedTag.id,
      })

      closeDeleteTagDialog()
    } catch (error) {
      logger.error('Error deleting tag definition:', error)
    }
  }

  const selectedTagUsage = selectedTag ? getTagUsage(selectedTag.tagSlot) : null

  /** Deleting can't be undone, so its prompt never quotes a count that failed to refresh. */
  const deletedTagUsage = tagUsageFailed ? null : selectedTagUsage

  const tagUsageError = (
    <SettingsQueryErrorState
      error={null}
      fallback='Failed to load document counts'
      isRetrying={isFetchingTagUsage}
      onRetry={() => void refetchTagUsage()}
      variant='inline'
    />
  )

  const handleClose = (openState: boolean) => {
    if (!openState) {
      setIsCreatingTag(false)
      setCreateTagForm({
        displayName: '',
        fieldType: 'text',
      })
    }
    onOpenChange(openState)
  }

  return (
    <>
      <ChipModal open={open} onOpenChange={handleClose} srTitle='Tags' size='sm'>
        <ChipModalHeader onClose={() => handleClose(false)}>
          <div className='flex items-center justify-between'>
            <span>Tags</span>
          </div>
        </ChipModalHeader>

        <ChipModalBody>
          <ChipModalField
            type='custom'
            submitOnEnter={false}
            title={
              <>
                Tags
                {tagsLoaded && (
                  <>
                    :{' '}
                    <span className='pl-1.5 text-[var(--text-tertiary)]'>
                      {kbTagDefinitions.length} defined
                    </span>
                  </>
                )}
              </>
            }
          >
            <div className='flex flex-col gap-2'>
              {tagsFailed ? (
                <SettingsQueryErrorState
                  error={null}
                  fallback='Failed to load tags'
                  isRetrying={isFetchingTags}
                  onRetry={() => void refetchTags()}
                  variant='inline'
                />
              ) : (
                !tagsLoaded && <Skeleton className='h-10 w-full rounded-lg' />
              )}

              {tagsLoaded && kbTagDefinitions.length === 0 && !isCreatingTag && (
                <div className='rounded-md border p-4 text-center'>
                  <p className='text-caption text-[var(--text-tertiary)]'>No tags yet</p>
                </div>
              )}

              {kbTagDefinitions.length > 0 && tagUsageUnread && tagUsageError}

              {kbTagDefinitions.map((tag) => {
                const usage = getTagUsage(tag.tagSlot)
                return (
                  <div
                    key={tag.id}
                    role='button'
                    tabIndex={0}
                    className='flex cursor-pointer items-center gap-2 rounded-sm border p-2 hover-hover:bg-[var(--surface-2)]'
                    onClick={() => handleViewDocuments(tag)}
                    onKeyDown={(event) => {
                      if (event.target !== event.currentTarget) return
                      handleKeyboardActivation(event, () => handleViewDocuments(tag))
                    }}
                  >
                    <span className='min-w-0 truncate text-caption text-[var(--text-primary)]'>
                      {tag.displayName}
                    </span>
                    <span className='rounded-[3px] bg-[var(--surface-3)] px-1.5 py-0.5 text-micro text-[var(--text-muted)]'>
                      {FIELD_TYPE_LABELS[tag.fieldType] || tag.fieldType}
                    </span>
                    <div className='mb-[-1.5px] h-[14px] w-[1.25px] shrink-0 rounded-full bg-[var(--border-1)]' />
                    <span className='min-w-0 flex-1 text-caption text-[var(--text-muted)]'>
                      {usage && formatDocumentCount(usage.documentCount)}
                    </span>
                    <div className='flex shrink-0 items-center gap-1'>
                      <Button
                        aria-label='Delete tag'
                        variant='ghost'
                        onClick={(e) => {
                          e.stopPropagation()
                          handleDeleteTagClick(tag)
                        }}
                        className='size-4 p-0 text-[var(--text-muted)] hover-hover:text-[var(--text-error)]'
                      >
                        <Trash className='size-3' />
                      </Button>
                    </div>
                  </div>
                )
              })}

              {!isCreatingTag && (
                <Button
                  variant='default'
                  onClick={openTagCreator}
                  disabled={
                    !tagsLoaded || !SUPPORTED_FIELD_TYPES.some((type) => hasAvailableSlots(type))
                  }
                  className='w-full'
                >
                  Add tag
                </Button>
              )}

              {isCreatingTag && (
                <div className='space-y-2 rounded-md border p-3'>
                  <ChipModalField
                    type='custom'
                    title='Tag name'
                    flush
                    error={tagNameConflict ? 'A tag with this name already exists' : undefined}
                  >
                    <ChipInput
                      value={createTagForm.displayName}
                      onChange={(e) =>
                        setCreateTagForm({ ...createTagForm, displayName: e.target.value })
                      }
                      placeholder='Enter tag name'
                      maxLength={KNOWLEDGE_TAG_DISPLAY_NAME_MAX_LENGTH}
                      error={Boolean(tagNameConflict)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && canSaveTag()) {
                          e.preventDefault()
                          saveTagDefinition()
                        }
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          cancelCreatingTag()
                        }
                      }}
                    />
                  </ChipModalField>

                  <ChipModalField
                    type='custom'
                    title='Type'
                    flush
                    error={
                      !hasAvailableSlots(createTagForm.fieldType)
                        ? 'Tag limit reached for this type. Choose another type.'
                        : undefined
                    }
                  >
                    <ChipCombobox
                      options={fieldTypeOptions}
                      value={createTagForm.fieldType}
                      onChange={(value) => setCreateTagForm({ ...createTagForm, fieldType: value })}
                      placeholder='Select type'
                    />
                  </ChipModalField>

                  <div className='flex gap-2'>
                    <Button variant='default' onClick={cancelCreatingTag} className='flex-1'>
                      Cancel
                    </Button>
                    <Button
                      variant='primary'
                      onClick={saveTagDefinition}
                      className='flex-1'
                      disabled={
                        !canSaveTag() ||
                        createTagMutation.isPending ||
                        !hasAvailableSlots(createTagForm.fieldType)
                      }
                    >
                      {createTagMutation.isPending ? 'Creating...' : 'Create tag'}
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

      <ChipConfirmModal
        open={deleteTagDialogOpen}
        onOpenChange={(openState) => {
          if (openState) {
            setDeleteTagDialogOpen(true)
          } else {
            closeDeleteTagDialog()
          }
        }}
        srTitle='Delete tag'
        title='Delete tag'
        text={[
          'Delete ',
          { text: selectedTag?.displayName ?? 'this tag', bold: true },
          '? ',
          {
            text: `It will be removed from ${deletedTagUsage ? formatDocumentCount(deletedTagUsage.documentCount) : 'every document that uses it'}.`,
            error: true,
          },
          ' This cannot be undone.',
        ]}
        confirm={{
          label: 'Delete tag',
          onClick: confirmDeleteTag,
          pending: deleteTagMutation.isPending,
          pendingLabel: 'Deleting...',
        }}
      >
        {tagUsageFailed && tagUsageError}
        {deletedTagUsage && deletedTagUsage.documentCount > 0 && (
          <ChipModalField type='custom' title='Affected documents'>
            <DocumentList
              documents={deletedTagUsage.documents}
              totalCount={deletedTagUsage.documentCount}
            />
          </ChipModalField>
        )}
      </ChipConfirmModal>

      <ChipModal
        open={viewDocumentsDialogOpen}
        onOpenChange={setViewDocumentsDialogOpen}
        srTitle={`Documents using "${selectedTag?.displayName}"`}
        size='sm'
      >
        <ChipModalHeader onClose={() => setViewDocumentsDialogOpen(false)}>
          Documents using "{selectedTag?.displayName}"
        </ChipModalHeader>
        <ChipModalBody>
          <div className='flex flex-col gap-2 px-2'>
            {tagUsageUnread
              ? tagUsageError
              : !selectedTagUsage && <Skeleton className='h-10 w-full rounded-lg' />}
            {selectedTagUsage && (
              <p className='text-[var(--text-secondary)]'>
                {formatDocumentCount(selectedTagUsage.documentCount)}
                {selectedTagUsage.documentCount !== 1 ? ' use' : ' uses'} this tag.
              </p>
            )}

            {selectedTagUsage && selectedTagUsage.documentCount > 0 && (
              <DocumentList
                documents={selectedTagUsage.documents}
                totalCount={selectedTagUsage.documentCount}
              />
            )}
          </div>
        </ChipModalBody>
        <ChipModalFooter
          onCancel={() => setViewDocumentsDialogOpen(false)}
          primaryAction={{ label: 'Close', onClick: () => setViewDocumentsDialogOpen(false) }}
        />
      </ChipModal>
    </>
  )
}
