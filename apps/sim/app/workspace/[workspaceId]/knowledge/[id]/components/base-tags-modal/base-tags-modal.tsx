'use client'

import { useMemo, useState } from 'react'
import {
  activityListClass,
  ActivityRow,
  Badge,
  Chip,
  ChipConfirmModal,
  ChipDropdown,
  type ChipDropdownOption,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  EmptyLine,
  RowActionsMenu,
} from '@sim/emcn'
import { Plus, Trash } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { formatCount } from '@sim/utils/formatting'
import { getDocumentIcon } from '@/components/icons/document-icons'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { TagUsageData } from '@/lib/api/contracts/knowledge'
import {
  FIELD_TYPE_LABELS,
  KNOWLEDGE_TAG_DISPLAY_NAME_MAX_LENGTH,
  SUPPORTED_FIELD_TYPES,
  TAG_SLOT_CONFIG,
} from '@/lib/knowledge/constants'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import {
  EMPTY_TAG_DEFINITIONS,
  type TagDefinition,
} from '@/hooks/kb/use-knowledge-base-tag-definitions'
import {
  useCreateTagDefinition,
  useDeleteTagDefinition,
  useTagDefinitionsQuery,
  useTagUsageQuery,
} from '@/hooks/queries/kb/knowledge'

/** The Type dropdown's trigger id, so its name keeps the selected type after the title. */
const TAG_TYPE_TRIGGER_ID = 'base-tag-type-trigger'

const logger = createLogger('BaseTagsModal')

interface DocumentListProps {
  documents: Array<{ id: string; name: string; tagValue: string }>
  totalCount: number
}

function DocumentList({ documents, totalCount }: DocumentListProps) {
  const displayLimit = 5
  const hasMore = totalCount > displayLimit

  return (
    <div className='rounded-lg border border-[var(--border)]'>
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
                  <div className='h-3.5 w-px shrink-0 bg-[var(--border)]' />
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
            and {formatCount(totalCount - displayLimit)} more documents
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
  const tagDefinitionsQuery = useTagDefinitionsQuery(knowledgeBaseId)
  const tagDefinitionsFailed = isBlockingQueryError(tagDefinitionsQuery)
  const kbTagDefinitions = ((tagDefinitionsFailed ? undefined : tagDefinitionsQuery.data) ??
    EMPTY_TAG_DEFINITIONS) as TagDefinition[]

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

  const tagUsageQuery = useTagUsageQuery(knowledgeBaseId, { enabled: open })
  const refetchTagUsage = tagUsageQuery.refetch
  const tagUsage = isBlockingQueryError(tagUsageQuery) ? undefined : tagUsageQuery.data
  const tagUsageError = tagUsageQuery.isError && (
    <SettingsQueryErrorState
      error={tagUsageQuery.error}
      fallback="Couldn't load which documents use these tags"
      isRetrying={tagUsageQuery.isFetching}
      onRetry={() => void refetchTagUsage()}
    />
  )

  /** Undefined until usage has been read, so an unread or failed count never reads as none. */
  const getTagUsage = (tagSlot: string): TagUsageData | undefined =>
    tagUsage &&
    (tagUsage.find((usage) => usage.tagSlot === tagSlot) ?? {
      tagName: '',
      tagSlot,
      documentCount: 0,
      documents: [],
    })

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

  const fieldTypeOptions: ChipDropdownOption[] = useMemo(() => {
    return SUPPORTED_FIELD_TYPES.reduce<ChipDropdownOption[]>((acc, type) => {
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

  const selectedTagUsage = selectedTag ? getTagUsage(selectedTag.tagSlot) : null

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
        <ChipModalHeader onClose={() => handleClose(false)}>Tags</ChipModalHeader>

        <ChipModalBody>
          <div className='px-2'>
            <div className='flex flex-col gap-2'>
              {tagDefinitionsQuery.isError ? (
                <SettingsQueryErrorState
                  error={tagDefinitionsQuery.error}
                  fallback="Couldn't load tags"
                  isRetrying={tagDefinitionsQuery.isFetching}
                  onRetry={() => void tagDefinitionsQuery.refetch()}
                />
              ) : (
                tagDefinitionsQuery.isSuccess &&
                kbTagDefinitions.length === 0 &&
                !isCreatingTag && <EmptyLine>No tags yet</EmptyLine>
              )}
              {tagUsageError}

              <ul className={activityListClass}>
                {kbTagDefinitions.map((tag) => {
                  const usage = getTagUsage(tag.tagSlot)
                  return (
                    <ActivityRow
                      key={tag.id}
                      onOpen={() => void handleViewDocuments(tag)}
                      aria-label={`View documents tagged ${tag.displayName}`}
                      density='compact'
                      title={tag.displayName}
                      textMetadata={
                        <span className='flex min-w-0 items-center gap-2'>
                          <Badge>{FIELD_TYPE_LABELS[tag.fieldType] || tag.fieldType}</Badge>
                          {usage &&
                            `${formatCount(usage.documentCount)} document${usage.documentCount !== 1 ? 's' : ''}`}
                        </span>
                      }
                      actions={
                        <RowActionsMenu
                          label={`Actions for ${tag.displayName}`}
                          actions={[
                            {
                              label: 'Delete',
                              icon: Trash,
                              destructive: true,
                              onSelect: () => void handleDeleteTagClick(tag),
                            },
                          ]}
                        />
                      }
                    />
                  )
                })}
              </ul>

              {!isCreatingTag && !tagDefinitionsFailed && (
                <Chip
                  className='self-start'
                  leftIcon={Plus}
                  onClick={openTagCreator}
                  disabled={!SUPPORTED_FIELD_TYPES.some((type) => hasAvailableSlots(type))}
                >
                  Add tag
                </Chip>
              )}

              {isCreatingTag && (
                <div className='flex flex-col gap-3 py-2'>
                  <ChipModalField
                    type='custom'
                    title='Tag name'
                    flush
                    error={tagNameConflict ? 'A tag with this name already exists' : undefined}
                  >
                    {(aria) => (
                      <ChipInput
                        {...aria}
                        value={createTagForm.displayName}
                        onChange={(e) =>
                          setCreateTagForm({ ...createTagForm, displayName: e.target.value })
                        }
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
                    )}
                  </ChipModalField>

                  <ChipModalField
                    type='custom'
                    title='Type'
                    flush
                    error={
                      !hasAvailableSlots(createTagForm.fieldType)
                        ? 'Tag limit reached for this type. Select another type.'
                        : undefined
                    }
                  >
                    {(aria) => (
                      <ChipDropdown
                        {...aria}
                        id={TAG_TYPE_TRIGGER_ID}
                        aria-labelledby={`${aria['aria-labelledby']} ${TAG_TYPE_TRIGGER_ID}`}
                        align='start'
                        fullWidth
                        options={fieldTypeOptions}
                        value={createTagForm.fieldType}
                        onChange={(value) =>
                          setCreateTagForm({ ...createTagForm, fieldType: value })
                        }
                        placeholder='Select type'
                      />
                    )}
                  </ChipModalField>

                  <div className='flex justify-end gap-2'>
                    <Chip onClick={cancelCreatingTag}>Cancel</Chip>
                    <Chip
                      variant='primary'
                      onClick={saveTagDefinition}
                      disabled={
                        !canSaveTag() ||
                        createTagMutation.isPending ||
                        !hasAvailableSlots(createTagForm.fieldType)
                      }
                    >
                      {createTagMutation.isPending ? 'Creating…' : 'Create tag'}
                    </Chip>
                  </div>
                </div>
              )}
            </div>
          </div>
        </ChipModalBody>

        <ChipModalFooter
          hideCancel
          defaultAction='none'
          primaryAction={{ label: 'Done', onClick: () => handleClose(false) }}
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
        title='Delete tag'
        text={[
          { text: selectedTag?.displayName ?? 'This tag', bold: true },
          {
            text: selectedTagUsage
              ? ` is removed from ${formatCount(selectedTagUsage.documentCount)} document${selectedTagUsage.documentCount !== 1 ? 's' : ''}.`
              : ' is deleted.',
          },
          ' This cannot be undone',
        ]}
        confirm={{
          label: 'Delete',
          onClick: () =>
            selectedTag &&
            deleteTagMutation.mutateAsync({ knowledgeBaseId, tagDefinitionId: selectedTag.id }),
          pendingLabel: 'Deleting…',
        }}
      >
        {tagUsageError}
        {selectedTagUsage && selectedTagUsage.documentCount > 0 && (
          <ChipModalField type='custom' title='Affected documents'>
            <DocumentList
              documents={selectedTagUsage.documents}
              totalCount={selectedTagUsage.documentCount}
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
            {tagUsageError}
            {selectedTagUsage && (
              <>
                <p className='text-[var(--text-muted)]'>
                  {formatCount(selectedTagUsage.documentCount)} document
                  {selectedTagUsage.documentCount !== 1 ? 's use' : ' uses'} this tag
                </p>
                {selectedTagUsage.documentCount > 0 && (
                  <DocumentList
                    documents={selectedTagUsage.documents}
                    totalCount={selectedTagUsage.documentCount}
                  />
                )}
              </>
            )}
          </div>
        </ChipModalBody>
        <ChipModalFooter
          hideCancel
          primaryAction={{ label: 'Done', onClick: () => setViewDocumentsDialogOpen(false) }}
        />
      </ChipModal>
    </>
  )
}
