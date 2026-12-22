'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Dialog } from '@sim/emcn/dialog'
import { SelectField, TextField } from '@sim/emcn/field'
import { Icon } from '@sim/emcn/icon'
import { Menu } from '@sim/emcn/menu'
import { FailureNotice } from '@sim/emcn/status'
import {
  formatTagValue,
  tagTypeGlyph,
} from '@/app/(product)/_components/workspace/knowledge/knowledge-base/model'
import { RecordRows } from '@/app/(product)/_components/workspace/record-rows/record-rows'
import {
  FIELD_TYPE_LABELS,
  KNOWLEDGE_TAG_DISPLAY_NAME_MAX_LENGTH,
  SUPPORTED_FIELD_TYPES,
  TAG_SLOT_CONFIG,
  type TagDefinitionData,
  type TagUsageData,
  useCreateTagDefinition,
  useDeleteTagDefinition,
  useTagDefinitionsQuery,
  useTagUsageQuery,
} from '@/app/(product)/_lib/data/knowledge'
import { plural } from '@/app/(product)/_lib/shared/plural'

type FieldType = (typeof SUPPORTED_FIELD_TYPES)[number]

type View = { kind: 'list' } | { kind: 'create' } | { kind: 'documents'; tagId: string }

const LIST: View = { kind: 'list' }

interface TaggedDocumentsProps {
  fieldType: string
  usage: TagUsageData
}

/** The documents a tag is on, each with its value; past the ones the server names, a count. */
function TaggedDocuments({ fieldType, usage }: TaggedDocumentsProps) {
  const hidden = usage.documentCount - usage.documents.length
  return (
    <RecordRows label='Documents' empty='No documents' bounded>
      {usage.documents.map((document) => (
        <ActivityRow
          key={document.id}
          density='compact'
          readOnly
          leading={<Icon name='I075' />}
          title={document.name}
          detail={document.tagValue ? formatTagValue(document.tagValue, fieldType) : undefined}
        />
      ))}
      {hidden > 0 && (
        <ActivityRow density='compact' readOnly title={`And ${plural(hidden, 'more document')}`} />
      )}
    </RecordRows>
  )
}

interface BaseTagsModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  knowledgeBaseId: string
  /** A reader sees the tags and their documents; only an editor creates or deletes one. */
  canEdit: boolean
}

/**
 * A knowledge base's tag definitions: each with its type and how many documents use it, the
 * documents behind a tag, deleting a tag with the documents it leaves, and creating one in a free
 * slot of its type.
 */
export function BaseTagsModal({
  open,
  onOpenChange,
  knowledgeBaseId,
  canEdit,
}: BaseTagsModalProps) {
  const definitions = useTagDefinitionsQuery(knowledgeBaseId)
  const usage = useTagUsageQuery(knowledgeBaseId, { enabled: open })
  const createTag = useCreateTagDefinition()
  const deleteTag = useDeleteTagDefinition()
  const [view, setView] = useState<View>(LIST)
  const [name, setName] = useState('')
  const [fieldType, setFieldType] = useState<FieldType>('text')
  const [deleting, setDeleting] = useState<TagDefinitionData | null>(null)

  const tags = definitions.data ?? []
  /** Undefined until usage has been read, so an unread or failed count never reads as none. */
  const usageFor = (tag: TagDefinitionData): TagUsageData | undefined =>
    usage.data &&
    (usage.data.find((entry) => entry.tagSlot === tag.tagSlot) ?? {
      tagName: tag.displayName,
      tagSlot: tag.tagSlot,
      documentCount: 0,
      documents: [],
    })
  const usageFailure = usage.error && !usage.data && (
    <FailureNotice
      message='Could not load which documents use these tags'
      retrying={usage.isFetching}
      onRetry={() => void usage.refetch()}
    />
  )
  const available = SUPPORTED_FIELD_TYPES.filter(
    (type) => tags.filter((tag) => tag.fieldType === type).length < TAG_SLOT_CONFIG[type].maxSlots
  )
  const trimmed = name.trim()
  const conflict =
    trimmed.length > 0 &&
    tags.some((tag) => tag.displayName.toLowerCase() === trimmed.toLowerCase())
  const typeFull = !available.includes(fieldType)

  function close() {
    setView(LIST)
    setName('')
    onOpenChange(false)
  }

  function startCreate() {
    setName('')
    setFieldType(available[0] ?? 'text')
    setView({ kind: 'create' })
  }

  function showDocuments(tag: TagDefinitionData) {
    void usage.refetch()
    setView({ kind: 'documents', tagId: tag.id })
  }

  const viewed = view.kind === 'documents' ? tags.find((tag) => tag.id === view.tagId) : undefined
  const viewedUsage = viewed && usageFor(viewed)
  const deletingUsage = deleting ? usageFor(deleting) : undefined

  return (
    <>
      {view.kind === 'create' && canEdit ? (
        <Dialog
          open={open}
          onOpenChange={(next) => {
            if (!next) close()
          }}
          title='New tag'
          confirmLabel={createTag.isPending ? 'Creating…' : 'Create tag'}
          confirmDisabled={!trimmed || conflict || typeFull}
          onBack={() => setView(LIST)}
          onConfirm={async () => {
            await createTag.mutateAsync({
              knowledgeBaseId,
              displayName: trimmed,
              fieldType,
            })
            setName('')
            setView(LIST)
            return false
          }}
        >
          <TextField
            label='Name'
            placeholder='Enter tag name'
            value={name}
            onChange={setName}
            maxLength={KNOWLEDGE_TAG_DISPLAY_NAME_MAX_LENGTH}
            required
            error={conflict ? 'A tag with this name already exists' : undefined}
          />
          <SelectField
            label='Type'
            value={fieldType}
            onValueChange={(value) => {
              const type = SUPPORTED_FIELD_TYPES.find((entry) => entry === value)
              if (type) setFieldType(type)
            }}
            options={SUPPORTED_FIELD_TYPES.map((type) => {
              const full = !available.includes(type)
              return {
                value: type,
                label: FIELD_TYPE_LABELS[type] ?? type,
                disabled: full,
                disabledReason: full
                  ? `A base holds ${plural(TAG_SLOT_CONFIG[type].maxSlots, `${type} tag`)}`
                  : undefined,
              }
            })}
            error={typeFull ? 'This base holds no more tags of this type' : undefined}
          />
        </Dialog>
      ) : view.kind === 'documents' && viewed ? (
        <Dialog
          open={open}
          onOpenChange={(next) => {
            if (!next) close()
          }}
          title={viewed.displayName}
          description={
            viewedUsage &&
            `Used by ${viewedUsage.documentCount === 0 ? 'no documents' : plural(viewedUsage.documentCount, 'document')}`
          }
          onBack={() => setView(LIST)}
        >
          {usageFailure}
          {viewedUsage && viewedUsage.documentCount > 0 && (
            <TaggedDocuments fieldType={viewed.fieldType} usage={viewedUsage} />
          )}
        </Dialog>
      ) : (
        <Dialog
          open={open}
          onOpenChange={(next) => {
            if (!next) close()
          }}
          title='Tags'
          cancelLabel='Close'
          confirmLabel={canEdit ? 'New tag' : undefined}
          confirmDisabled={available.length === 0}
          onConfirm={() => {
            startCreate()
            return false
          }}
        >
          {definitions.error && !definitions.data ? (
            <FailureNotice
              message='Could not load tags'
              retrying={definitions.isFetching}
              onRetry={() => void definitions.refetch()}
            />
          ) : (
            definitions.status === 'success' && (
              <>
                {usageFailure}
                <RecordRows label='Tags' empty='No tags yet' bounded>
                  {tags.map((tag) => {
                    const count = usageFor(tag)?.documentCount
                    return (
                      <ActivityRow
                        key={tag.id}
                        density='compact'
                        leading={
                          <Icon
                            name={tagTypeGlyph(tag.fieldType)}
                            label={FIELD_TYPE_LABELS[tag.fieldType] ?? tag.fieldType}
                          />
                        }
                        title={tag.displayName}
                        detail={count === undefined ? undefined : plural(count, 'document')}
                        onOpen={() => showDocuments(tag)}
                        options={
                          canEdit ? (
                            <Menu
                              label='Tag actions'
                              icon='I108'
                              actions={[
                                {
                                  id: 'delete',
                                  label: 'Delete tag',
                                  icon: 'trash',
                                  destructive: true,
                                  onSelect: () => {
                                    void usage.refetch()
                                    setDeleting(tag)
                                  },
                                },
                              ]}
                            />
                          ) : undefined
                        }
                      />
                    )
                  })}
                </RecordRows>
              </>
            )
          )}
        </Dialog>
      )}
      <AlertDialog
        target={deleting}
        onClose={() => setDeleting(null)}
        title={(tag) => `Delete ${tag.displayName}`}
        description={
          deletingUsage?.documentCount
            ? `Its value is removed from ${plural(deletingUsage.documentCount, 'document')}. This cannot be undone`
            : 'This cannot be undone'
        }
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={(tag) => deleteTag.mutateAsync({ knowledgeBaseId, tagDefinitionId: tag.id })}
      >
        {usageFailure}
        {deleting && deletingUsage && deletingUsage.documentCount > 0 && (
          <TaggedDocuments fieldType={deleting.fieldType} usage={deletingUsage} />
        )}
      </AlertDialog>
    </>
  )
}
