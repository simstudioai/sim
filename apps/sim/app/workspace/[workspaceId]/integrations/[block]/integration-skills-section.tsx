'use client'

import { useMemo, useRef, useState } from 'react'
import { ActivityRow, toast } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { AgentSkillsIcon } from '@/components/icons'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import { toastError } from '@/lib/api/client/error-toast'
import { captureEvent } from '@/lib/posthog/client'
import { IntegrationSection } from '@/app/workspace/[workspaceId]/integrations/components/integration-section'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import { isSkillNameConflictError } from '@/app/workspace/[workspaceId]/skills/components/utils'
import type { SuggestedSkill } from '@/blocks/types'
import { useCreateSkill, useSkills } from '@/hooks/queries/skills'
import { usePostHog } from '@/hooks/use-posthog'

interface IntegrationSkillsSectionProps {
  skills: readonly SuggestedSkill[]
  workspaceId: string
  integrationType: string
}

interface SkillRowProps {
  skill: SuggestedSkill
  added: boolean
  pending: boolean
  /** The workspace's skills haven't loaded, so whether this one is added isn't known yet. */
  loading: boolean
  /** Readers can't create skills, so they see only the Added state. */
  canAdd: boolean
  onAdd: () => void
}

function SkillRow({ skill, added, pending, loading, canAdd, onAdd }: SkillRowProps) {
  return (
    <ActivityRow
      readOnly
      leading={<AgentSkillsIcon />}
      title={skill.name}
      detail={skill.description}
      textMetadata={added ? 'Added' : undefined}
      actions={
        !added && canAdd ? (
          <SettingsRowActions
            subject={skill.name}
            actions={[
              {
                id: 'add',
                label: pending ? 'Adding…' : 'Add',
                icon: Plus,
                primary: true,
                disabled: pending || loading,
                disabledReason: loading ? 'Loading skills' : undefined,
                onSelect: onAdd,
              },
            ]}
          />
        ) : undefined
      }
    />
  )
}

/**
 * Curated, research-backed skills for an integration. Each row adds the skill
 * to the workspace via the same `useCreateSkill` mutation the Skills page uses;
 * `useSkills` is the single source of truth for the "Added" state, so a skill
 * removed elsewhere correctly reverts to "Add".
 */
export function IntegrationSkillsSection({
  skills,
  workspaceId,
  integrationType,
}: IntegrationSkillsSectionProps) {
  const posthog = usePostHog()
  const { hasEditRole } = useUserPermissionsContext()
  const { data: existingSkills = [], isPending, isPlaceholderData } = useSkills(workspaceId)
  const createSkill = useCreateSkill()
  const skillsReady = !isPending && !isPlaceholderData
  const [pendingNames, setPendingNames] = useState<ReadonlySet<string>>(new Set())
  const inFlightRef = useRef<Set<string> | null>(null)
  const inFlight = (inFlightRef.current ??= new Set())

  const existingNames = useMemo(() => new Set(existingSkills.map((s) => s.name)), [existingSkills])

  const handleAdd = async (skill: SuggestedSkill, position: number) => {
    if (inFlight.has(skill.name)) return
    inFlight.add(skill.name)
    setPendingNames((prev) => new Set(prev).add(skill.name))
    try {
      await createSkill.mutateAsync({ workspaceId, skill })
      captureEvent(posthog, 'integration_skill_added', {
        workspace_id: workspaceId,
        integration_type: integrationType,
        skill_name: skill.name,
        position,
        skill_count: skills.length,
      })
    } catch (error) {
      // A name conflict just means the skill is already in this workspace —
      // everyone with workspace access can already see and use it, so there is
      // nothing to request and retrying can never succeed.
      if (isSkillNameConflictError(error)) {
        toast.error("Couldn't add skill", {
          description: `"${skill.name}" is already in this workspace`,
        })
      } else {
        toastError("Couldn't add skill", error)
      }
    } finally {
      inFlight.delete(skill.name)
      setPendingNames((prev) => {
        const next = new Set(prev)
        next.delete(skill.name)
        return next
      })
    }
  }

  return (
    <IntegrationSection label='Skills'>
      {skills.map((skill, index) => (
        <SkillRow
          key={skill.name}
          skill={skill}
          added={skillsReady && existingNames.has(skill.name)}
          pending={pendingNames.has(skill.name)}
          loading={!skillsReady}
          canAdd={hasEditRole}
          onAdd={() => handleAdd(skill, index)}
        />
      ))}
    </IntegrationSection>
  )
}
