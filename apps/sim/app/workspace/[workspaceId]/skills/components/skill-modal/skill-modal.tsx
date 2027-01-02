'use client'

import { useState } from 'react'
import { ChipModal, ChipModalBody, ChipModalFooter, ChipModalHeader } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import {
  SkillFields,
  skillReadOnlyReason,
  useSkillDraft,
} from '@/app/workspace/[workspaceId]/skills/components/skill-fields'
import { SkillImportButton } from '@/app/workspace/[workspaceId]/skills/components/skill-import'
import type { SkillDefinition } from '@/hooks/queries/skills'
import { useCreateSkill, useUpdateSkill } from '@/hooks/queries/skills'

const logger = createLogger('SkillModal')

interface SkillModalProps {
  workspaceId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onSave: () => void
  /** The skill to edit; absent to create one. */
  initialValues?: SkillDefinition
}

/**
 * Creates a workspace skill, or edits one the viewer may change, from a block's skill list without
 * leaving the canvas. The same fields as the skill pages; a new skill can start from an imported
 * SKILL.md or ZIP.
 */
export function SkillModal({
  workspaceId,
  open,
  onOpenChange,
  onSave,
  initialValues,
}: SkillModalProps) {
  const createSkill = useCreateSkill()
  const updateSkill = useUpdateSkill()
  const skill = useSkillDraft()
  const { draft } = skill
  const [prevOpen, setPrevOpen] = useState(false)
  const [prevSkillId, setPrevSkillId] = useState(initialValues?.id)

  // Reset by skill id, not object identity: a background refetch of the open skill keeps the draft.
  if ((open && !prevOpen) || (open && initialValues?.id !== prevSkillId)) {
    skill.seed(initialValues)
  }
  if (open !== prevOpen) setPrevOpen(open)
  if (initialValues?.id !== prevSkillId) setPrevSkillId(initialValues?.id)

  const isEditing = !!initialValues
  // New skills belong to their creator; an existing one needs editor access, and built-ins never change.
  const readOnly = !!initialValues && (!!initialValues.readOnly || !initialValues.canEdit)
  const saving = createSkill.isPending || updateSkill.isPending
  const hasChanges = !initialValues || Object.keys(skill.changedFrom(initialValues)).length > 0

  const handleSave = async () => {
    if (!skill.validate()) return
    try {
      if (initialValues) {
        await updateSkill.mutateAsync({ workspaceId, skillId: initialValues.id, updates: draft })
      } else {
        await createSkill.mutateAsync({ workspaceId, skill: draft })
      }
      onSave()
    } catch (error) {
      skill.failSave(error, "Couldn't save skill")
      logger.error('Failed to save skill', error)
    }
  }

  const title = isEditing ? 'Edit skill' : 'New skill'

  return (
    <ChipModal
      open={open}
      onOpenChange={onOpenChange}
      srTitle={title}
      size='lg'
      dismissDisabled={saving}
    >
      <ChipModalHeader onClose={() => onOpenChange(false)}>{title}</ChipModalHeader>
      <ChipModalBody>
        <div className='flex flex-col gap-5 px-2'>
          <SkillFields
            skill={skill}
            workspaceId={workspaceId}
            contentKeyPrefix={initialValues?.id}
            disabled={readOnly || saving}
            readOnlyReason={
              initialValues
                ? skillReadOnlyReason(!!initialValues.readOnly, !!initialValues.canEdit)
                : null
            }
            contentMaxHeight={360}
          />
        </div>
      </ChipModalBody>
      {!readOnly && (
        <ChipModalFooter
          secondaryActions={
            isEditing
              ? undefined
              : [
                  {
                    custom: (
                      <SkillImportButton edge='start' onImport={skill.seed} disabled={saving} />
                    ),
                  },
                ]
          }
          onCancel={() => onOpenChange(false)}
          primaryAction={{
            label: saving ? 'Saving…' : isEditing ? 'Save' : 'Create',
            onClick: () => void handleSave(),
            disabled: saving || !hasChanges,
          }}
        />
      )}
    </ChipModal>
  )
}
