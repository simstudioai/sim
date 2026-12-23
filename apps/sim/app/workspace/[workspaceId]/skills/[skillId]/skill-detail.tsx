'use client'

import { useState } from 'react'
import { ChipConfirmModal, toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { useRouter } from 'next/navigation'
import { DetailsPage } from '@/components/details-header/details-header'
import { AgentSkillsIcon } from '@/components/icons'
import { AddPeopleModal } from '@/components/permissions'
import { ResourceLoadError } from '@/components/resource-states'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { toastError } from '@/lib/api/client/error-toast'
import { getUserFacingErrorMessage, readableData } from '@/lib/api/client/errors'
import { useUnsavedChangesGuard } from '@/app/workspace/[workspaceId]/components/credential-detail'
import { ErrorShell } from '@/app/workspace/[workspaceId]/components/error'
import { deleteAction, shareAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { UnsavedChangesModal } from '@/app/workspace/[workspaceId]/components/unsaved-changes-modal'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { SkillEditorsCard } from '@/app/workspace/[workspaceId]/skills/[skillId]/components/skill-editors-card'
import {
  type SkillFieldErrors,
  SkillFields,
} from '@/app/workspace/[workspaceId]/skills/components/skill-fields'
import { useSkillEditorsController } from '@/app/workspace/[workspaceId]/skills/components/skill-members'
import {
  isSkillNameConflictError,
  parseSkillMarkdown,
  validateSkillName,
} from '@/app/workspace/[workspaceId]/skills/components/utils'
import { useDeleteSkill, useSkills, useUpdateSkill } from '@/hooks/queries/skills'

const logger = createLogger('SkillDetail')

interface SkillDetailProps {
  workspaceId: string
  skillId: string
}

/**
 * Full-page skill detail: Back, the skill with its commands (Share, Discard, Save, then Delete),
 * editable Name / Description / Content sections, and the Skill Editors roster. Non-editors and
 * built-in template skills render read-only; commands pause while the connection is down.
 */
export function SkillDetail({ workspaceId, skillId }: SkillDetailProps) {
  const router = useRouter()
  const skillsHref = `/workspace/${workspaceId}/skills`

  const skillsQuery = useSkills(workspaceId)
  const {
    isPending,
    isPlaceholderData,
    error: skillsError,
    isFetching: isSkillsFetching,
    refetch: refetchSkills,
  } = skillsQuery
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
  const { editPausedReason } = useUserPermissionsContext()

  const [nameDraft, setNameDraft] = useState('')
  const [descriptionDraft, setDescriptionDraft] = useState('')
  const [contentDraft, setContentDraft] = useState('')
  /** Bumped to remount the seed-once rich Content editor on programmatic sets. */
  const [contentSeed, setContentSeed] = useState(0)
  const [errors, setErrors] = useState<SkillFieldErrors>({})
  const [shareOpen, setShareOpen] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [prevSkillId, setPrevSkillId] = useState<string | null>(null)

  /** Applies a full skill shape to all three drafts and remounts the Content editor. */
  const seedDrafts = (source: { name: string; description: string; content: string }) => {
    setNameDraft(source.name)
    setDescriptionDraft(source.description)
    setContentDraft(source.content)
    setErrors({})
    setContentSeed((seed) => seed + 1)
  }

  // Seed drafts when the skill first resolves (or the route id changes); a
  // background refetch of the same skill must not clobber an in-progress edit.
  if (skill && skill.id !== prevSkillId) {
    setPrevSkillId(skill.id)
    seedDrafts(skill)
  }

  const isDirty =
    !!skill &&
    !isBuiltin &&
    (nameDraft !== skill.name ||
      descriptionDraft !== skill.description ||
      contentDraft !== skill.content)

  const guard = useUnsavedChangesGuard({ isDirty, backHref: skillsHref })

  const handleSave = async () => {
    if (!skill || !canEdit || !isDirty || updateSkill.isPending) return

    const newErrors: SkillFieldErrors = {}
    const nameError = validateSkillName(nameDraft)
    if (nameError) newErrors.name = nameError
    if (!descriptionDraft.trim()) newErrors.description = 'Description is required'
    if (!contentDraft.trim()) newErrors.content = 'Content is required'
    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors)
      return
    }

    try {
      // Partial update: only the fields that changed go over the wire.
      await updateSkill.mutateAsync({
        workspaceId,
        skillId: skill.id,
        updates: {
          ...(nameDraft !== skill.name ? { name: nameDraft } : {}),
          ...(descriptionDraft !== skill.description ? { description: descriptionDraft } : {}),
          ...(contentDraft !== skill.content ? { content: contentDraft } : {}),
        },
      })
      setErrors({})
      toast.success(`Saved "${nameDraft}"`)
    } catch (error) {
      if (isSkillNameConflictError(error)) {
        setErrors({ name: getErrorMessage(error, 'This skill name is already taken') })
      } else {
        toastError("Couldn't save skill", error)
      }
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

  /**
   * Pasting a full SKILL.md destructures it into the fields. Gated on a real
   * YAML `name:` key so a stray `---` or heading-only snippet pastes as
   * ordinary content instead of silently overwriting all three fields.
   */
  const handleContentPaste = (text: string): boolean => {
    const parsed = parseSkillMarkdown(text)
    if (!parsed.nameFromFrontmatter) return false
    seedDrafts(parsed)
    return true
  }

  const handleDiscard = () => {
    if (skill) seedDrafts(skill)
  }

  const paused = { disabled: Boolean(editPausedReason), disabledReason: editPausedReason }
  const actions = canEdit
    ? [
        shareAction(() => setShareOpen(true), paused),
        deleteAction(() => setShowDeleteConfirm(true), {
          disabled: deleteSkill.isPending || paused.disabled,
          disabledReason: editPausedReason,
        }),
        ...saveDiscardActions({
          dirty: isDirty,
          saving: updateSkill.isPending,
          onSave: handleSave,
          onDiscard: handleDiscard,
          saveDisabled: paused.disabled,
          saveTooltip: editPausedReason,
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

  const loadError = skillsError && (
    <ResourceLoadError
      message={getUserFacingErrorMessage(skillsError, "Couldn't load skill")}
      isRetrying={isSkillsFetching}
      onRetry={() => void refetchSkills()}
    />
  )

  if (!skill && loadError) {
    return <DetailsPage {...header}>{loadError}</DetailsPage>
  }

  if (!skill) return <ErrorShell title='Skill not found' />

  const readOnly = isBuiltin || !canEdit || paused.disabled
  const lockReason = isBuiltin
    ? 'Built-in skills are read-only'
    : !canEdit
      ? 'Only skill editors can edit this skill'
      : (editPausedReason ?? null)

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

        <SkillFields
          name={nameDraft}
          description={descriptionDraft}
          content={contentDraft}
          onNameChange={(value) => {
            setNameDraft(value)
            if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }))
          }}
          onDescriptionChange={(value) => {
            setDescriptionDraft(value)
            if (errors.description) setErrors((prev) => ({ ...prev, description: undefined }))
          }}
          onContentChange={(value) => {
            setContentDraft(value)
            if (errors.content) setErrors((prev) => ({ ...prev, content: undefined }))
          }}
          errors={errors}
          contentKey={`${skill.id}:${contentSeed}`}
          workspaceId={workspaceId}
          disabled={readOnly}
          lockReason={lockReason}
          onPasteText={handleContentPaste}
        />

        {!isBuiltin && <SkillEditorsCard editors={editors} canEdit={canEdit} />}
      </DetailsPage>

      <ChipConfirmModal
        open={showDeleteConfirm}
        onOpenChange={setShowDeleteConfirm}
        title='Delete skill'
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
