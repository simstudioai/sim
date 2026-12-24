'use client'

import { toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { useRouter } from 'next/navigation'
import { DetailsPage } from '@/components/details-header/details-header'
import { EmptyState } from '@/components/empty-state/empty-state'
import { AgentSkillsIcon } from '@/components/icons'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { SettingsSection } from '@/components/settings/settings-section'
import { UnsavedChangesModal } from '@/components/unsaved-changes-modal/unsaved-changes-modal'
import { useUnsavedChangesGuard } from '@/app/workspace/[workspaceId]/components/credential-detail/hooks/use-unsaved-changes-guard'
import { useWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import {
  SkillFields,
  useSkillDraft,
} from '@/app/workspace/[workspaceId]/skills/components/skill-fields'
import { SkillImportButton } from '@/app/workspace/[workspaceId]/skills/components/skill-import'
import { useCreateSkill } from '@/hooks/queries/skills'
import { useUserPermissions } from '@/hooks/use-user-permissions'

const logger = createLogger('SkillCreate')

interface SkillCreateProps {
  workspaceId: string
}

/**
 * Full-page skill creation, mirroring the skill detail surface: Back, the new skill with its
 * commands (Import, Discard, Create), and the editable Details.
 * Importing a SKILL.md prefills all three fields in place.
 */
export function SkillCreate({ workspaceId }: SkillCreateProps) {
  const router = useRouter()
  const skillsHref = `/workspace/${workspaceId}/skills`
  /**
   * The list hides New skill from read-only members; a direct link gets the reason, not a form that
   * fails. Read from the host context like the list: skills save over HTTP, so the role alone decides.
   */
  const { canEdit: hasEditRole } = useUserPermissions(useWorkspaceHostContext().viewer.permission)

  const createSkill = useCreateSkill()
  const skill = useSkillDraft()
  const { draft } = skill

  const isDirty = !!draft.name.trim() || !!draft.description.trim() || !!draft.content.trim()

  const guard = useUnsavedChangesGuard({ isDirty, backHref: skillsHref })

  const handleCreate = async () => {
    if (createSkill.isPending || !skill.validate()) return
    try {
      const { created } = await createSkill.mutateAsync({ workspaceId, skill: draft })
      toast.success(`"${draft.name}" created`)
      // Detach the guard so its Back trap can't fire mid-navigation; `replace` then
      // consumes the seeded entry rather than stacking another.
      guard.release()
      router.replace(created ? `${skillsHref}/${created.id}` : skillsHref)
    } catch (error) {
      skill.failSave(error, "Couldn't create skill")
      logger.error('Failed to create skill', error)
    }
  }

  const header = { backHref: skillsHref, onBack: guard.handleBackClick }

  if (!hasEditRole) {
    return (
      <DetailsPage {...header}>
        <EmptyState inset='none' title='Creating skills needs write access. Ask your admin' />
      </DetailsPage>
    )
  }

  return (
    <>
      <DetailsPage
        {...header}
        subject={{
          title: 'New skill',
          leading: <AgentSkillsIcon />,
          controls: <SkillImportButton onImport={skill.seed} disabled={createSkill.isPending} />,
          actions: saveDiscardActions({
            dirty: isDirty,
            saving: createSkill.isPending,
            onSave: handleCreate,
            onDiscard: () => skill.seed(),
            creating: true,
          }),
        }}
      >
        <SettingsSection label='Details'>
          <SkillFields skill={skill} workspaceId={workspaceId} disabled={createSkill.isPending} />
        </SettingsSection>
      </DetailsPage>

      <UnsavedChangesModal
        open={guard.showUnsavedAlert}
        onOpenChange={guard.setShowUnsavedAlert}
        onDiscard={guard.confirmDiscard}
      />
    </>
  )
}
