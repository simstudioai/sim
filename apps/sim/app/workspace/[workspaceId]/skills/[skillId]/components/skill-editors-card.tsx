'use client'

import { SKILL_EDITOR_ROLE_OPTIONS, skillEditorLockReason } from '@/components/permissions'
import { ResourceLoadError } from '@/components/resource-states'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { MemberRow } from '@/app/workspace/[workspaceId]/settings/components/member-row'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { RoleSelect } from '@/app/workspace/[workspaceId]/settings/components/team-management/components/role-select/role-select'
import type { SkillEditorsController } from '@/app/workspace/[workspaceId]/skills/components/skill-members'

interface SkillEditorsCardProps {
  editors: SkillEditorsController
  /** Whether the viewer can edit the skill (and therefore manage its editors). */
  canEdit: boolean
}

/**
 * Page-styled editor roster for the skill detail page: workspace admins
 * (derived, always editors) and explicitly added editors. Everyone in the
 * workspace can already see and use the skill — this list gates editing only.
 * Adding people happens through the header Share action.
 *
 * Rows are the shared {@link MemberRow}, as on the credential detail surface. Skill membership
 * is binary, so every row's role reads `Editor`; a derived (workspace-admin) row also locks
 * Remove and explains the inheritance on hover.
 */
export function SkillEditorsCard({ editors, canEdit }: SkillEditorsCardProps) {
  if (editors.editorsLoading && !editors.editorsError) return null
  return (
    <SettingsList
      title='Skill editors'
      status={
        editors.editorsError ? (
          <ResourceLoadError
            message={getUserFacingErrorMessage(editors.editorsError, "Couldn't load editors")}
            isRetrying={editors.editorsFetching}
            onRetry={editors.refetchEditors}
          />
        ) : undefined
      }
    >
      {editors.editors.map((editor) => {
        const lockReason = skillEditorLockReason(editor.isWorkspaceAdmin)
        return (
          <MemberRow
            key={editor.id}
            name={editor.userName}
            email={editor.userEmail ?? editor.userName ?? ''}
            image={editor.userImage}
            role={
              <RoleSelect
                value='editor'
                options={SKILL_EDITOR_ROLE_OPTIONS}
                editable={false}
                lockReason={lockReason}
                onChange={() => {}}
                aria-label={`Role of ${editor.userEmail ?? editor.userName ?? editor.userId}`}
              />
            }
            actions={
              canEdit
                ? [
                    deleteAction(() => editors.removeEditor(editor.userId), {
                      label: 'Remove',
                      disabled: editor.isWorkspaceAdmin,
                      disabledReason: lockReason ?? undefined,
                    }),
                  ]
                : undefined
            }
          />
        )
      })}
    </SettingsList>
  )
}
