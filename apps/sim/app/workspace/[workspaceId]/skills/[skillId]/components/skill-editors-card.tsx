'use client'

import { skillEditorLockReason } from '@/components/permissions'
import { QueryLoadError } from '@/components/resource-states'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { MemberRow } from '@/app/workspace/[workspaceId]/settings/components/member-row'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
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
 * Rows are the shared {@link MemberRow}. Skill membership is binary, so rows carry no role; a
 * derived (workspace-admin) row's Remove is disabled with the reason.
 */
export function SkillEditorsCard({ editors, canEdit }: SkillEditorsCardProps) {
  const { editorsQuery } = editors
  if (editors.editorsLoading && !editorsQuery.error) return null
  return (
    <SettingsList
      title='Skill editors'
      status={
        editorsQuery.error ? (
          <QueryLoadError query={editorsQuery} fallback="Couldn't load editors" />
        ) : undefined
      }
    >
      {editors.editors.map((editor) => (
        <MemberRow
          key={editor.id}
          name={editor.userName}
          email={editor.userEmail ?? editor.userName ?? ''}
          image={editor.userImage}
          actions={
            canEdit
              ? [
                  deleteAction(() => editors.removeEditor(editor.userId), {
                    label: 'Remove',
                    disabled: editor.isWorkspaceAdmin,
                    disabledReason: skillEditorLockReason(editor.isWorkspaceAdmin) ?? undefined,
                  }),
                ]
              : undefined
          }
        />
      ))}
    </SettingsList>
  )
}
