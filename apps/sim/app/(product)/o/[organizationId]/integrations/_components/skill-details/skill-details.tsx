'use client'

import { useRef, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Avatar } from '@sim/emcn/avatar'
import { Button } from '@sim/emcn/button'
import { DataTable, TableLabel } from '@sim/emcn/data-display'
import { Dialog } from '@sim/emcn/dialog'
import { EmptyState } from '@sim/emcn/empty-state'
import { Icon } from '@sim/emcn/icon'
import { Menu } from '@sim/emcn/menu'
import { OverflowText } from '@sim/emcn/overflow-text'
import { FailureNotice } from '@sim/emcn/status'
import { Tabs } from '@sim/emcn/tabs'
import { RecipientField } from '@sim/emcn-platform/workspace-fields'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryStates } from 'nuqs'
import { toast } from '@/lib/toast/sink'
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
  readSkillFile,
  SKILL_IMPORT_ACCEPT,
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
import { useWorkspaceUserPermissions } from '@/app/(product)/_lib/data/tables/permissions'
import { resourceDetailParams } from '@/app/(product)/_lib/integrations/center-navigation'
import styles from '@/app/(product)/o/[organizationId]/integrations/_components/skill-details/skill-details.module.css'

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
  const { canEdit: canWrite } = useWorkspaceUserPermissions(workspaceId ?? '')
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
  const [importing, setImporting] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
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

  async function importFile(file: File) {
    setImporting(true)
    try {
      const parsed = await readSkillFile(file)
      setDraft({ name: parsed.name, description: parsed.description, content: parsed.content })
      setErrors({})
    } catch (error) {
      toast.error("Couldn't import skill", {
        description: getErrorMessage(error, 'Please try a .md or .zip file.'),
      })
    } finally {
      setImporting(false)
    }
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
        toast.error(skill ? "Couldn't save skill" : "Couldn't create skill", {
          description: getErrorMessage(error, 'Please try again in a moment.'),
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
        ? 'You need to be a skill editor to edit this skill'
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
              {skill ? (
                <Button
                  variant='destructive'
                  disabled={remove.isPending}
                  onClick={() => setDeleting(true)}
                >
                  Delete
                </Button>
              ) : (
                <Button
                  variant='outline'
                  disabled={importing || pending}
                  onClick={() => fileInput.current?.click()}
                >
                  Import
                </Button>
              )}
              <Button
                variant='outline'
                disabled={!dirty || pending || !workspaceId}
                onClick={() => void save()}
              >
                {skill ? 'Save' : 'Create skill'}
              </Button>
              {skill && workspaceId && !builtin && (
                <Button variant='outline' onClick={() => setInviting(true)}>
                  Invite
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
      <input
        ref={fileInput}
        type='file'
        accept={SKILL_IMPORT_ACCEPT}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void importFile(file)
        }}
      />
      {inviting && skill && workspaceId && (
        <SkillInvite workspaceId={workspaceId} skill={skill} onClose={() => setInviting(false)} />
      )}
      {deleting && skill && workspaceId && (
        <AlertDialog
          target={deleting}
          onClose={() => setDeleting(false)}
          title={`Delete ${skill.name}`}
          description='This removes the skill from your integrations.'
          confirmLabel='Delete'
          pendingLabel='Deleting…'
          onConfirm={async () => {
            try {
              await remove.mutateAsync({ workspaceId, skillId: skill.id })
            } catch (error) {
              toast.error("Couldn't delete skill", {
                description: getErrorMessage(error, 'Please try again in a moment.'),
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
      description='Let people in this workspace edit this skill.'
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
  const roster = editors.data ?? []

  async function removeFromRoster(userId: string) {
    try {
      await removeEditor.mutateAsync({ skillId: skill.id, workspaceId, userId })
    } catch (error) {
      toast.error("Couldn't remove editor", {
        description: getErrorMessage(error, 'Please try again in a moment.'),
      })
    }
  }

  return (
    <div className={styles.access}>
      {editors.error ? (
        <FailureNotice
          message="Couldn't load editors. You may no longer have access to this skill."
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
            { key: 'email', label: 'Email', kind: 'text', showFrom: 'compact' },
          ]}
          rows={roster.map((editor) => {
            const name = editor.userName ?? editor.userEmail ?? ''
            return {
              id: editor.id,
              values: { name, email: editor.userEmail ?? undefined },
              cells: {
                name: (
                  <TableLabel
                    leading={
                      <Avatar name={name} src={editor.userImage ?? undefined} size='inline' />
                    }
                    compactDetail={editor.userEmail ?? '—'}
                  >
                    {name}
                  </TableLabel>
                ),
                email: (
                  <span className={styles.email}>
                    <OverflowText text={editor.userEmail ?? '—'}>
                      {editor.userEmail ?? '—'}
                    </OverflowText>
                  </span>
                ),
              },
              action: canEdit ? (
                <Menu
                  label={`Manage ${name}`}
                  icon='I108'
                  triggerSize='default'
                  align='end'
                  actions={[
                    {
                      id: 'remove',
                      label: 'Remove',
                      destructive: true,
                      disabled: editor.isWorkspaceAdmin,
                      disabledReason: 'Workspace admins are automatically skill editors',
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
