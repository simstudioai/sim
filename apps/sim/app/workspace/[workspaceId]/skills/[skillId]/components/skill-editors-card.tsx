'use client'

import { useState } from 'react'
import { ChipConfirmModal } from '@sim/emcn'
import { skillEditorLockReason } from '@/components/permissions'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsList } from '@/components/settings/settings-list'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { MemberRow } from '@/app/workspace/[workspaceId]/settings/components/member-row'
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
 * derived (workspace-admin) row's Remove is disabled with the reason. Remove asks first, as every
 * other member removal does.
 */
export function SkillEditorsCard({ editors, canEdit }: SkillEditorsCardProps) {
  const [pendingRemoval, setPendingRemoval] = useState<{ userId: string; name: string } | null>(
    null
  )
  const { editorsQuery } = editors
  if (editors.editorsLoading && !editorsQuery.error) return null
  return (
    <>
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
                    deleteAction(
                      () =>
                        setPendingRemoval({
                          userId: editor.userId,
                          name: editor.userName ?? editor.userEmail ?? 'editor',
                        }),
                      {
                        label: 'Remove',
                        disabled: editor.isWorkspaceAdmin,
                        disabledReason: skillEditorLockReason(editor.isWorkspaceAdmin) ?? undefined,
                      }
                    ),
                  ]
                : undefined
            }
          />
        ))}
      </SettingsList>
      <ChipConfirmModal
        open={pendingRemoval !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRemoval(null)
        }}
        title={pendingRemoval ? `Remove ${pendingRemoval.name}` : 'Remove editor'}
        text='They can no longer edit this skill'
        confirm={{
          label: 'Remove',
          onClick: () => pendingRemoval && editors.removeEditor(pendingRemoval.userId),
          pendingLabel: 'Removing…',
        }}
      />
    </>
  )
}
