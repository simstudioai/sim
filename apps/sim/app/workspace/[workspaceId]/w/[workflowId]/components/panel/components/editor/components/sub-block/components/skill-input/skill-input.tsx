'use client'

import { useCallback, useMemo, useState } from 'react'
import { cn, Combobox, type ComboboxOptionGroup, handleKeyboardActivation } from '@sim/emcn'
import { Plus, Trash } from '@sim/emcn/icons'
import { AgentSkillsIcon } from '@/components/icons'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { SkillModal } from '@/app/workspace/[workspaceId]/skills/components/skill-modal'
import { CardRowActions } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/card-row-actions'
import { formatDisplayText } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/formatted-text'
import { getWorkflowSearchLabelHighlight } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/workflow-search-highlight'
import { useCardRowEditing } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-card-row-editing'
import { useSubBlockValue } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-sub-block-value'
import { useActiveSearchTarget } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/providers/active-search-target-provider'
import { type SkillDefinition, useSkills } from '@/hooks/queries/skills'
import { usePermissionConfig } from '@/hooks/use-permission-config'

interface StoredSkill {
  skillId: string
  name?: string
}

interface SkillInputProps {
  blockId: string
  subBlockId: string
  isPreview?: boolean
  previewValue?: unknown
  disabled?: boolean
}

export function SkillInput({
  blockId,
  subBlockId,
  isPreview,
  previewValue,
  disabled,
}: SkillInputProps) {
  const activeSearchTarget = useActiveSearchTarget()
  const { workspaceId } = useWorkflowScope()

  const rowEditing = useCardRowEditing(Boolean(isPreview), Boolean(isPreview || disabled))
  const { isCapabilityAllowed } = usePermissionConfig()
  const { data: workspaceSkills = [] } = useSkills(workspaceId)
  const [value, setValue] = useSubBlockValue<StoredSkill[]>(blockId, subBlockId)
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [editingSkillId, setEditingSkillId] = useState<string | null>(null)
  const [editingSkillSnapshot, setEditingSkillSnapshot] = useState<SkillDefinition | null>(null)

  const skillsById = useMemo(
    () => new Map(workspaceSkills.map((skill) => [skill.id, skill])),
    [workspaceSkills]
  )

  // Prefer the live query cache so the modal reflects concurrent edits, but
  // fall back to the click-time snapshot when a background refetch drops the
  // skill — otherwise the modal would close mid-edit and silently discard the
  // draft; saving surfaces the real server error instead.
  const editingSkill = editingSkillId
    ? (skillsById.get(editingSkillId) ?? editingSkillSnapshot)
    : null

  const selectedSkills: StoredSkill[] = useMemo(() => {
    if (isPreview && previewValue) {
      return Array.isArray(previewValue) ? previewValue : []
    }
    return Array.isArray(value) ? value : []
  }, [isPreview, previewValue, value])

  const selectedIds = useMemo(() => new Set(selectedSkills.map((s) => s.skillId)), [selectedSkills])

  const skillsDisabled = !isCapabilityAllowed('skills.use')

  const skillGroups = useMemo((): ComboboxOptionGroup[] => {
    const groups: ComboboxOptionGroup[] = []

    if (!skillsDisabled) {
      groups.push({
        items: [
          {
            label: 'New skill',
            value: 'action-create-skill',
            icon: Plus,
            onSelect: () => {
              setShowCreateModal(true)
            },
            disabled: isPreview,
          },
        ],
      })
    }

    const availableSkills = workspaceSkills.filter((s) => !selectedIds.has(s.id))
    if (!skillsDisabled && availableSkills.length > 0) {
      groups.push({
        section: 'Skills',
        items: availableSkills.map((s) => {
          return {
            label: s.name,
            value: `skill-${s.id}`,
            icon: AgentSkillsIcon,
            onSelect: () => {
              const newSkills: StoredSkill[] = [...selectedSkills, { skillId: s.id, name: s.name }]
              setValue(newSkills)
            },
          }
        }),
      })
    }

    return groups
  }, [workspaceSkills, selectedIds, selectedSkills, setValue, isPreview, skillsDisabled])

  const handleRemove = useCallback(
    (skillId: string) => {
      const newSkills = selectedSkills.filter((s) => s.skillId !== skillId)
      setValue(newSkills)
    },
    [selectedSkills, setValue]
  )

  const handleSkillSaved = useCallback(() => {
    setShowCreateModal(false)
    setEditingSkillId(null)
    setEditingSkillSnapshot(null)
  }, [])

  const resolveSkillName = useCallback(
    (stored: StoredSkill): string => {
      const found = skillsById.get(stored.skillId)
      return found?.name ?? stored.name ?? stored.skillId
    },
    [skillsById]
  )

  return (
    <>
      <div className='w-full space-y-2'>
        <Combobox
          options={[]}
          groups={skillGroups}
          placeholder='Add skill…'
          disabled={disabled}
          searchable
          searchPlaceholder='Search skills…'
          maxHeight={240}
          emptyMessage='No matching skills'
        />

        {selectedSkills.length > 0 &&
          selectedSkills.map((stored, index) => {
            const fullSkill = skillsById.get(stored.skillId)
            const skillName = resolveSkillName(stored)
            const openEdit =
              fullSkill && !disabled && !isPreview
                ? () => {
                    setEditingSkillId(fullSkill.id)
                    setEditingSkillSnapshot(fullSkill)
                  }
                : undefined
            const workflowSearchHighlight = getWorkflowSearchLabelHighlight({
              activeSearchTarget,
              blockId,
              subBlockId,
              valuePath: [index, 'name'],
              label: skillName,
            })
            return (
              <div
                key={stored.skillId}
                className='group relative flex flex-col overflow-hidden rounded-sm border border-[var(--border)] transition-all duration-200 ease-in-out'
              >
                {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- role is 'button' whenever it takes the handlers; it holds its own buttons, so it cannot be a <button> */}
                <div
                  className={cn(
                    'flex items-center justify-between gap-2 rounded-t-sm bg-[var(--surface-4)] px-2 py-1.5',
                    openEdit && 'cursor-pointer'
                  )}
                  role={openEdit ? 'button' : undefined}
                  tabIndex={openEdit ? 0 : undefined}
                  onClick={openEdit}
                  onKeyDown={
                    openEdit ? (event) => handleKeyboardActivation(event, openEdit) : undefined
                  }
                >
                  <div className='flex min-w-0 flex-1 items-center gap-2'>
                    <div className='flex size-4 shrink-0 items-center justify-center rounded-sm bg-[var(--border)]'>
                      <AgentSkillsIcon className='size-2.5 text-[var(--text-icon)]' />
                    </div>
                    <span className='truncate text-control text-[var(--text-primary)]'>
                      {formatDisplayText(skillName, { workflowSearchHighlight })}
                    </span>
                  </div>
                  {!rowEditing.hidden && (
                    <div
                      role='presentation'
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      <CardRowActions
                        blockedReason={rowEditing.blockedReason}
                        actions={[
                          {
                            label: 'Remove skill',
                            icon: Trash,
                            onClick: () => handleRemove(stored.skillId),
                            destructive: true,
                          },
                        ]}
                      />
                    </div>
                  )}
                </div>
              </div>
            )
          })}
      </div>

      <SkillModal
        workspaceId={workspaceId}
        open={showCreateModal || !!editingSkill}
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            setShowCreateModal(false)
            setEditingSkillId(null)
            setEditingSkillSnapshot(null)
          }
        }}
        onSave={handleSkillSaved}
        initialValues={editingSkill ?? undefined}
      />
    </>
  )
}
