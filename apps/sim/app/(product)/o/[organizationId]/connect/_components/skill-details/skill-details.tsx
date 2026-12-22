'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { DataTable } from '@sim/emcn/data-display'
import { Dialog } from '@sim/emcn/dialog'
import { EmptyState } from '@sim/emcn/empty-state'
import { Icon } from '@sim/emcn/icon'
import { Menu } from '@sim/emcn/menu'
import { FailureNotice } from '@sim/emcn/status'
import { Tabs } from '@sim/emcn/tabs'
import { RecipientField } from '@sim/emcn-platform/workspace-fields'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryStates } from 'nuqs'
import { toast } from '@/lib/toast/sink'
import { DetailCell, PersonCell } from '@/app/(product)/_components/people-cells/people-cells'
import {
  DirectoryBack,
  DirectorySubject,
} from '@/app/(product)/_components/resource-directory/resource-directory'
import {
  type SkillDraft,
  type SkillErrors,
  SkillFields,
  validateSkillDraft,
} from '@/app/(product)/_components/skill-fields/skill-fields'
import { useSettingsUnsavedGuard } from '@/app/(product)/_lib/data/settings-guard'
import {
  isSkillNameConflictError,
  type SkillDefinition,
  useCreateSkill,
  useDeleteSkill,
  useRemoveSkillMember,
  useSkillMembers,
  useSkills,
  useUpdateSkill,
  useUpsertSkillMember,
  useWorkspacePermissionsQuery,
} from '@/app/(product)/_lib/data/skills'
import { useWorkspaceRole } from '@/app/(product)/_lib/data/workspace-capabilities'
import { resourceDetailParams } from '@/app/(product)/_lib/integrations/connect-navigation'
import { plural } from '@/app/(product)/_lib/shared/plural'
import styles from '@/app/(product)/o/[organizationId]/connect/_components/skill-details/skill-details.module.css'

const EMPTY_DRAFT: SkillDraft = { name: '', description: '', content: '' }

function draftOf(skill: SkillDefinition): SkillDraft {
  return { name: skill.name, description: skill.description, content: skill.content }
}

interface SkillDetailsProps {
  /** The workspace the skill belongs to; absent while the viewer's workspaces load. */
  workspaceId?: string
  /** The open skill, or `null` for a new one. */
  skillId: string | null
  backHref: string
  onBack: () => void
  onCreated: (skillId: string) => void
}

/**
 * A workspace skill's details and editors, or a new skill. Editors change its content and roster;
 * everyone else in the workspace reads it, and built-in skills are read-only for all.
 */
export function SkillDetails({
  workspaceId,
  skillId,
  backHref,
  onBack,
  onCreated,
}: SkillDetailsProps) {
  const skills = useSkills(workspaceId ?? '')
  const create = useCreateSkill()
  const update = useUpdateSkill()
  const remove = useDeleteSkill()
  const [view, setView] = useQueryStates(resourceDetailParams)
  const listed = skills.isPlaceholderData ? undefined : skills.data
  const skill = skillId ? listed?.find((item) => item.id === skillId) : undefined
  const builtin = Boolean(skill?.readOnly)
  const { canEdit: canWrite } = useWorkspaceRole(workspaceId)
  const editable = skillId === null ? canWrite : Boolean(skill?.canEdit) && !builtin
  const saved = skill ? draftOf(skill) : EMPTY_DRAFT
  const [draft, setDraft] = useState(EMPTY_DRAFT)
  const [seededId, setSeededId] = useState<string | null>(null)
  if (skill && seededId !== skill.id) {
    setSeededId(skill.id)
    setDraft(draftOf(skill))
  }
  const [errors, setErrors] = useState<SkillErrors>({})
  const [deleting, setDeleting] = useState(false)
  const [inviting, setInviting] = useState(false)
  const dirty =
    editable &&
    (draft.name !== saved.name ||
      draft.description !== saved.description ||
      draft.content !== saved.content)
  const pending = create.isPending || update.isPending

  function discard() {
    setDraft(saved)
    setErrors({})
  }
  const { guardBack } = useSettingsUnsavedGuard({ isDirty: dirty, onDiscard: discard })

  function edit(next: SkillDraft, changed: readonly (keyof SkillDraft)[]) {
    setDraft(next)
    setErrors((current) => {
      const remaining = { ...current }
      for (const field of changed) delete remaining[field]
      return remaining
    })
  }

  async function save() {
    if (!workspaceId || !editable || !dirty || pending) return
    const found = validateSkillDraft(draft)
    if (Object.keys(found).length) return setErrors(found)
    try {
      if (!skill) {
        const { created } = await create.mutateAsync({ workspaceId, skill: draft })
        toast.success(`Created "${draft.name}"`)
        if (created) onCreated(created.id)
        else onBack()
        return
      }
      await update.mutateAsync({
        workspaceId,
        skillId: skill.id,
        updates: {
          ...(draft.name !== skill.name ? { name: draft.name } : {}),
          ...(draft.description !== skill.description ? { description: draft.description } : {}),
          ...(draft.content !== skill.content ? { content: draft.content } : {}),
        },
      })
      setErrors({})
      toast.success(`Saved "${draft.name}"`)
    } catch (error) {
      if (isSkillNameConflictError(error)) {
        setErrors({ name: getErrorMessage(error, 'This skill name is already taken.') })
      } else {
        toast.error(skill ? 'Could not save the skill' : 'Could not create the skill', {
          description: getErrorMessage(error, 'Try again.'),
        })
      }
    }
  }

  const back = (
    <DirectoryBack
      href={backHref}
      onNavigate={(event) => {
        event.preventDefault()
        guardBack(onBack)
      }}
    />
  )
  if (skills.error) {
    return (
      <>
        {back}
        <FailureNotice
          message='Could not load skills'
          retrying={skills.isFetching}
          onRetry={() => void skills.refetch()}
        />
      </>
    )
  }
  if (skillId && !skill) {
    const removed = remove.isPending || remove.isSuccess
    return (
      <>
        {back}
        {listed && !removed && <EmptyState title='This skill is no longer available.' />}
      </>
    )
  }

  const lockReason = editable
    ? undefined
    : builtin
      ? 'Built-in skills are read-only'
      : skill
        ? 'Only skill editors can edit this skill'
        : 'You need write access to this workspace to create a skill'
  const details = (
    <div className={styles.fields}>
      <SkillFields
        draft={draft}
        errors={errors}
        onEdit={edit}
        viewOnly={!editable}
        readOnlyReason={lockReason}
      />
    </div>
  )

  return (
    <>
      {back}
      <DirectorySubject
        leading={<Icon name='I044' />}
        title={skill?.name ?? 'Create skill'}
        detail={skill?.description}
        actions={
          editable ? (
            <>
              <Button
                iconLeft={skill ? 'I072' : 'I074'}
                disabled={!dirty || pending || !workspaceId}
                onClick={() => void save()}
              >
                {skill ? 'Save' : 'Create skill'}
              </Button>
              {skill && workspaceId && !builtin && (
                <Button iconLeft='invite' onClick={() => setInviting(true)}>
                  Invite
                </Button>
              )}
              {skill && (
                <Button
                  iconLeft='trash'
                  variant='destructive'
                  disabled={remove.isPending}
                  onClick={() => setDeleting(true)}
                >
                  Delete
                </Button>
              )}
            </>
          ) : undefined
        }
      />
      <form
        className={styles.form}
        aria-label='Skill details'
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <Tabs
          label='Skill details'
          current={skill && !builtin ? view.resourceTab : 'details'}
          onSelect={(resourceTab) => {
            if (resourceTab === 'details' || resourceTab === 'access') void setView({ resourceTab })
          }}
          items={
            skill && workspaceId && !builtin
              ? [
                  { id: 'details', label: 'Details', content: details },
                  {
                    id: 'access',
                    label: 'Access',
                    content: (
                      <SkillEditors workspaceId={workspaceId} skill={skill} canEdit={editable} />
                    ),
                  },
                ]
              : [{ id: 'details', label: 'Details', content: details }]
          }
        />
      </form>
      {inviting && skill && workspaceId && (
        <SkillInvite workspaceId={workspaceId} skill={skill} onClose={() => setInviting(false)} />
      )}
      {deleting && skill && workspaceId && (
        <AlertDialog
          target={deleting}
          onClose={() => setDeleting(false)}
          title={`Delete ${skill.name}`}
          description='Workflows and chats in this workspace can no longer use it'
          confirmLabel='Delete'
          pendingLabel='Deleting…'
          onConfirm={async () => {
            try {
              await remove.mutateAsync({ workspaceId, skillId: skill.id })
            } catch (error) {
              toast.error('Could not delete the skill', {
                description: getErrorMessage(error, 'Try again.'),
              })
              throw error
            }
            onBack()
          }}
        />
      )}
    </>
  )
}

interface SkillInviteProps {
  workspaceId: string
  skill: SkillDefinition
  onClose: () => void
}

/** Invite editors by email (L455, L481): an address must belong to someone in the workspace. */
function SkillInvite({ workspaceId, skill, onClose }: SkillInviteProps) {
  const editors = useSkillMembers(skill.id)
  const members = useWorkspacePermissionsQuery(workspaceId)
  const addEditor = useUpsertSkillMember()
  const onRoster = new Set((editors.data ?? []).map((editor) => editor.userId))
  const byEmail = new Map(
    (members.data?.users ?? [])
      .filter((person) => !onRoster.has(person.userId))
      .map((person) => [person.email.toLowerCase(), person.userId])
  )
  const [recipients, setRecipients] = useState<{ address: string; invalid?: boolean }[]>([])
  // The field's error also blocks the form's submit, so it shows only beside a rejected address.
  const rejected = recipients.some((recipient) => recipient.invalid)
  return (
    <Dialog
      open
      title='Invite editors'
      description='Let people in this workspace edit this skill'
      confirmLabel='Invite'
      confirmDisabled={!recipients.length || rejected}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      onConfirm={async () => {
        const userIds = recipients.flatMap(
          (recipient) => byEmail.get(recipient.address.toLowerCase()) ?? []
        )
        if (userIds.length !== recipients.length) {
          setRecipients(
            recipients.map((recipient) => ({
              ...recipient,
              invalid: !byEmail.has(recipient.address.toLowerCase()),
            }))
          )
          return false
        }
        const results = await Promise.allSettled(
          userIds.map((userId) => addEditor.mutateAsync({ skillId: skill.id, workspaceId, userId }))
        )
        const rejection = results.find(
          (result): result is PromiseRejectedResult => result.status === 'rejected'
        )
        if (rejection)
          throw new Error(getErrorMessage(rejection.reason, "Couldn't add everyone. Try again."))
        onClose()
      }}
    >
      <RecipientField
        label='Email addresses'
        placeholder='name@company.com'
        recipients={recipients}
        onRecipientsChange={setRecipients}
        error={
          rejected ? 'Only people in this workspace who cannot edit yet can be invited.' : undefined
        }
      />
    </Dialog>
  )
}

const ADMIN_EDITOR_REASON = 'Workspace admins are automatically skill editors'

interface SkillEditorsProps {
  workspaceId: string
  skill: SkillDefinition
  canEdit: boolean
}

/**
 * Who can edit the skill: workspace admins, always, and the people editors add. Everyone in the
 * workspace can already use it, so this roster gates editing only.
 */
function SkillEditors({ workspaceId, skill, canEdit }: SkillEditorsProps) {
  const editors = useSkillMembers(skill.id)
  const removeEditor = useRemoveSkillMember()
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const roster = editors.data ?? []
  const chosen = new Set(selectedIds)
  const selected = roster.filter((editor) => chosen.has(editor.id) && !editor.isWorkspaceAdmin)

  async function removeFromRoster(userId: string) {
    try {
      await removeEditor.mutateAsync({ skillId: skill.id, workspaceId, userId })
    } catch (error) {
      toast.error("Couldn't remove editor", {
        description: getErrorMessage(error, 'Try again.'),
      })
    }
  }

  /** Clears the selection at once, then selects again whoever could not be removed. */
  async function removeSelected() {
    const targets = selected
    setSelectedIds([])
    const results = await Promise.allSettled(
      targets.map((editor) =>
        removeEditor.mutateAsync({ skillId: skill.id, workspaceId, userId: editor.userId })
      )
    )
    const reasons = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    )
    if (!reasons.length) return
    const failed = targets.filter((_, index) => results[index].status === 'rejected')
    setSelectedIds((current) => [...new Set([...current, ...failed.map((editor) => editor.id)])])
    toast.error(`Couldn't remove ${plural(failed.length, 'editor')}`, {
      description: getErrorMessage(reasons[0], 'Try again.'),
    })
  }

  return (
    <div className={styles.access}>
      {editors.error ? (
        <FailureNotice
          message='Could not load editors. You may no longer have access to this skill.'
          retrying={editors.isFetching}
          onRetry={() => void editors.refetch()}
        />
      ) : (
        <DataTable
          title='Skill editors'
          titleHidden
          rowActions={canEdit}
          empty='No editors yet'
          columns={[
            { key: 'name', label: 'Name', kind: 'text', primary: true, width: 'regular' },
            { key: 'email', label: 'Email', kind: 'text', dropOrder: 1 },
          ]}
          selection={
            canEdit
              ? {
                  selectedIds: selected.map((editor) => editor.id),
                  onChange: setSelectedIds,
                  rowLabel: (row) => String(row.values.name ?? ''),
                  actions: (
                    <Button
                      iconLeft='I105'
                      variant='destructive'
                      onClick={() => void removeSelected()}
                    >
                      Remove access
                    </Button>
                  ),
                }
              : undefined
          }
          rows={roster.map((editor) => {
            const name = editor.userName ?? editor.userEmail ?? ''
            return {
              id: editor.id,
              values: { name, email: editor.userEmail ?? undefined },
              selectionDisabled: editor.isWorkspaceAdmin,
              selectionDisabledReason: ADMIN_EDITOR_REASON,
              cells: {
                name: (
                  <PersonCell
                    name={name}
                    image={editor.userImage ?? undefined}
                    detail={editor.userEmail ?? '—'}
                  />
                ),
                email: <DetailCell text={editor.userEmail ?? '—'} />,
              },
              action: canEdit ? (
                <Menu
                  label='Editor actions'
                  icon='I108'
                  align='end'
                  actions={[
                    {
                      id: 'remove',
                      label: 'Remove',
                      icon: 'I105',
                      destructive: true,
                      disabled: editor.isWorkspaceAdmin,
                      disabledReason: ADMIN_EDITOR_REASON,
                      onSelect: () => void removeFromRoster(editor.userId),
                    },
                  ]}
                />
              ) : undefined,
            }
          })}
        />
      )}
    </div>
  )
}
