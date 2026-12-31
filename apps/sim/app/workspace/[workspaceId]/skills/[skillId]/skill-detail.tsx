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
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { readableData } from '@/lib/api/client/errors'
import { deleteAction, shareAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { SkillEditorsCard } from '@/app/workspace/[workspaceId]/skills/[skillId]/components/skill-editors-card'
import {
  SkillFields,
  skillReadOnlyReason,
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
 * built-in template skills render read-only.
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
  // A delete removes the row from the list at once; hold it here so the page and its confirm stay
  // mounted until the delete settles, and a refused delete can show its error in the confirm.
  const [deletingSkill, setDeletingSkill] = useState<(typeof skills)[number] | null>(null)
  const skill = skills.find((s) => s.id === skillId) ?? deletingSkill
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

  const changes = skill ? draftState.changedFrom(skill) : {}
  const isDirty = !isBuiltin && Object.keys(changes).length > 0

  useSettingsUnsavedGuard({
    isDirty,
    navigationBlocked: updateSkill.isPending,
    onDiscard: () => skill && draftState.seed(skill),
  })

  const handleSave = async () => {
    if (!skill || !canEdit || !isDirty || updateSkill.isPending || !draftState.validate()) return
    try {
      // Partial update: only the fields that changed go over the wire.
      await updateSkill.mutateAsync({
        workspaceId,
        skillId: skill.id,
        updates: changes,
      })
      toast.success(`"${draft.name}" saved`)
    } catch (error) {
      draftState.failSave(error, "Couldn't save skill")
      logger.error('Failed to save skill', error)
    }
  }

  const handleConfirmDelete = async () => {
    if (!skill) return
    setDeletingSkill(skill)
    try {
      await deleteSkill.mutateAsync({ workspaceId, skillId: skill.id })
      router.replace(skillsHref)
    } catch (error) {
      setDeletingSkill(null)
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

  if (skillsLoading && !skill) {
    return <DetailsPage backHref={skillsHref} />
  }

  const loadError = skillsQuery.error && (
    <QueryLoadError query={skillsQuery} fallback="Couldn't load skill" />
  )

  if (!skill && loadError) {
    return <DetailsPage backHref={skillsHref}>{loadError}</DetailsPage>
  }

  if (!skill) {
    return (
      <DetailsPage backHref={skillsHref}>
        <EmptyState inset='none' title='Skill not found' />
      </DetailsPage>
    )
  }

  return (
    <>
      <DetailsPage
        backHref={skillsHref}
        subject={{
          title: skill.name,
          leading: <AgentSkillsIcon />,
          detail: isBuiltin ? 'Built-in skill' : skill.description,
          actions,
        }}
      >
        {loadError}

        {/* Headed only when the editors' section follows it; alone it needs no name. */}
        <SettingsSection label={isBuiltin ? undefined : 'Details'}>
          <SkillFields
            skill={draftState}
            workspaceId={workspaceId}
            contentKeyPrefix={skill.id}
            disabled={!canEdit}
            readOnlyReason={skillReadOnlyReason(isBuiltin, canEdit)}
          />
        </SettingsSection>

        {!isBuiltin && <SkillEditorsCard editors={editors} canEdit={canEdit} />}
      </DetailsPage>

      <ChipConfirmModal
        open={showDeleteConfirm}
        onOpenChange={setShowDeleteConfirm}
        title={`Delete ${skill.name}`}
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
    </>
  )
}
