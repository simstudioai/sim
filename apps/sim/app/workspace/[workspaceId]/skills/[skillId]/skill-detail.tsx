'use client'

import { useState } from 'react'
import { ChipConfirmModal, toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { useRouter } from 'next/navigation'
import { DetailsPage } from '@/components/details-header/details-header'
import { EmptyState } from '@/components/empty-state/empty-state'
import { AgentSkillsIcon } from '@/components/icons'
import { AddPeopleModal } from '@/components/permissions'
import { QueryLoadError } from '@/components/resource-states'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { SettingsSection } from '@/components/settings/settings-section'
import { UnsavedChangesModal } from '@/components/unsaved-changes-modal/unsaved-changes-modal'
import { readableData } from '@/lib/api/client/errors'
import { useUnsavedChangesGuard } from '@/app/workspace/[workspaceId]/components/credential-detail'
import { deleteAction, shareAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { SkillEditorsCard } from '@/app/workspace/[workspaceId]/skills/[skillId]/components/skill-editors-card'
import {
  SkillFields,
  useSkillDraft,
} from '@/app/workspace/[workspaceId]/skills/components/skill-fields'
import { useSkillEditorsController } from '@/app/workspace/[workspaceId]/skills/components/skill-members'
import { useDeleteSkill, useSkills, useUpdateSkill } from '@/hooks/queries/skills'

const logger = createLogger('SkillDetail')

interface SkillDetailProps {
  workspaceId: string
  skillId: string
}

/**
 * Full-page skill detail: Back, the skill with its commands (Share, Discard, Save, then Delete),
 * its editable Details, and the Skill editors roster. Non-editors and
 * built-in template skills render read-only; commands pause while the connection is down.
 */
export function SkillDetail({ workspaceId, skillId }: SkillDetailProps) {
  const router = useRouter()
  const skillsHref = `/workspace/${workspaceId}/skills`

  const skillsQuery = useSkills(workspaceId)
  const { isPending, isPlaceholderData } = skillsQuery
  const skills = readableData(skillsQuery) ?? []
  // `keepPreviousData` carries the old cache entry across a workspace-id change,
  // so another workspace's list can read as success with no match — treat that as
  // loading so the detail never flashes "Skill not found"
  const skillsLoading = isPending || isPlaceholderData
  const updateSkill = useUpdateSkill()
  const deleteSkill = useDeleteSkill()
  const skill = skills.find((s) => s.id === skillId) ?? null
  const isBuiltin = !!skill?.readOnly
  const editors = useSkillEditorsController({
    skillId,
    workspaceId,
    // Built-ins have no editors; skip the roster fetch (it would be refused).
    enabled: !!skill && !isBuiltin,
  })
  const canEdit = !isBuiltin && !!skill?.canEdit

  const draftState = useSkillDraft()
  const { draft } = draftState
  const [shareOpen, setShareOpen] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [prevSkillId, setPrevSkillId] = useState<string | null>(null)

  // Seed the draft when the skill first resolves (or the route id changes); a
  // background refetch of the same skill must not clobber an in-progress edit.
  if (skill && skill.id !== prevSkillId) {
    setPrevSkillId(skill.id)
    draftState.seed(skill)
  }

  const isDirty =
    !!skill &&
    !isBuiltin &&
    (draft.name !== skill.name ||
      draft.description !== skill.description ||
      draft.content !== skill.content)

  const guard = useUnsavedChangesGuard({ isDirty, backHref: skillsHref })

  const handleSave = async () => {
    if (!skill || !canEdit || !isDirty || updateSkill.isPending || !draftState.validate()) return
    try {
      // Partial update: only the fields that changed go over the wire.
      await updateSkill.mutateAsync({
        workspaceId,
        skillId: skill.id,
        updates: {
          ...(draft.name !== skill.name ? { name: draft.name } : {}),
          ...(draft.description !== skill.description ? { description: draft.description } : {}),
          ...(draft.content !== skill.content ? { content: draft.content } : {}),
        },
      })
      toast.success(`"${draft.name}" saved`)
    } catch (error) {
      draftState.failSave(error, "Couldn't save skill")
      logger.error('Failed to save skill', error)
    }
  }

  const handleConfirmDelete = async () => {
    if (!skill) return
    // Optimistic: the skill leaves the list cache before the request resolves, so
    // this surface goes clean mid-flight — release up front, rearm if it fails.
    guard.release()
    try {
      await deleteSkill.mutateAsync({ workspaceId, skillId: skill.id })
      router.replace(skillsHref)
    } catch (error) {
      guard.rearm()
      logger.error('Failed to delete skill', error)
      throw error
    }
  }

  const actions = canEdit
    ? [
        shareAction(() => setShareOpen(true)),
        deleteAction(() => setShowDeleteConfirm(true), { disabled: deleteSkill.isPending }),
        ...saveDiscardActions({
          dirty: isDirty,
          saving: updateSkill.isPending,
          onSave: handleSave,
          onDiscard: () => skill && draftState.seed(skill),
        }),
      ]
    : undefined
  const header = { backHref: skillsHref, onBack: guard.handleBackClick }

  // A delete is optimistic and settles before `router.replace` commits, so the row
  // is gone for a few frames while this surface is still mounted — hold the loading
  // frame through both phases instead of flashing "Skill not found" on the way out.
  if ((skillsLoading || deleteSkill.isPending || deleteSkill.isSuccess) && !skill) {
    return <DetailsPage {...header} />
  }

  const loadError = skillsQuery.error && (
    <QueryLoadError query={skillsQuery} fallback="Couldn't load skill" />
  )

  if (!skill && loadError) {
    return <DetailsPage {...header}>{loadError}</DetailsPage>
  }

  if (!skill) {
    return (
      <DetailsPage {...header}>
        <EmptyState inset='none' title='Skill not found' />
      </DetailsPage>
    )
  }

  return (
    <>
      <DetailsPage
        {...header}
        subject={{
          title: skill.name,
          leading: <AgentSkillsIcon />,
          detail: isBuiltin ? 'Built-in skill' : skill.description,
          actions,
        }}
      >
        {loadError}

        <SettingsSection label='Details'>
          <SkillFields
            skill={draftState}
            workspaceId={workspaceId}
            contentKeyPrefix={skill.id}
            disabled={!canEdit}
            readOnlyReason={
              isBuiltin
                ? 'Built-in skills are read-only'
                : canEdit
                  ? null
                  : 'Only skill editors can edit this skill'
            }
          />
        </SettingsSection>

        {!isBuiltin && <SkillEditorsCard editors={editors} canEdit={canEdit} />}
      </DetailsPage>

      <ChipConfirmModal
        open={showDeleteConfirm}
        onOpenChange={setShowDeleteConfirm}
        title={`Delete ${skill?.name ?? 'skill'}`}
        text='This cannot be undone'
        confirm={{
          label: 'Delete',
          onClick: handleConfirmDelete,
          pendingLabel: 'Deleting…',
        }}
      />

      <AddPeopleModal
        open={shareOpen}
        kind='skill'
        name={skill.name}
        onOpenChange={setShareOpen}
        existingMemberEmails={editors.existingEditorEmails}
        addMember={editors.addEditor}
        hideRole
      />

      <UnsavedChangesModal
        open={guard.showUnsavedAlert}
        onOpenChange={guard.setShowUnsavedAlert}
        onDiscard={guard.confirmDiscard}
      />
    </>
  )
}
