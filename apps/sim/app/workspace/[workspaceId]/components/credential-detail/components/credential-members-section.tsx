'use client'

import { useState } from 'react'
import { ChipConfirmModal, toast } from '@sim/emcn'
import { LogOut } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { useRouter } from 'next/navigation'
import {
  credentialRoleLockReason,
  MEMBER_ROLE_OPTIONS,
  type MemberRole,
} from '@/components/permissions'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { useSession } from '@/lib/auth/client'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { MemberRow } from '@/app/workspace/[workspaceId]/settings/components/member-row'
import type { RowAction } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { RoleSelect } from '@/app/workspace/[workspaceId]/settings/components/team-management/components/role-select/role-select'
import {
  useLeaveCredential,
  useRemoveWorkspaceCredentialMember,
  useUpsertWorkspaceCredentialMember,
  useWorkspaceCredentialMembers,
} from '@/hooks/queries/credentials'

const logger = createLogger('CredentialMembersSection')

interface CredentialMembersSectionProps {
  credentialId: string
  credentialName: string
  isAdmin: boolean
  /** Where the viewer lands after leaving, since leaving revokes their access. */
  leaveHref: string
}

/**
 * Active-member list for a credential: avatar + identity, a role dropdown, a
 * remove action for admins, and a leave action on the viewer's own row. The
 * last remaining admin cannot be demoted, removed, or leave. Shared by every
 * credential detail surface.
 */
export function CredentialMembersSection({
  credentialId,
  credentialName,
  isAdmin,
  leaveHref,
}: CredentialMembersSectionProps) {
  const router = useRouter()
  const { data: session } = useSession()
  const roster = useWorkspaceCredentialMembers(credentialId)
  const members = roster.data ?? []
  const upsertMember = useUpsertWorkspaceCredentialMember()
  const removeMember = useRemoveWorkspaceCredentialMember()
  const leaveCredential = useLeaveCredential()

  const [isLeaveConfirmOpen, setIsLeaveConfirmOpen] = useState(false)
  const [pendingRemoval, setPendingRemoval] = useState<{ userId: string; name: string } | null>(
    null
  )

  const viewerId = session?.user?.id
  const activeMembers = members.filter((member) => member.status === 'active')
  const explicitAdminCount = activeMembers.filter((member) => member.explicitAdmin).length
  const showActions = isAdmin || activeMembers.some((member) => member.userId === viewerId)

  const handleChangeMemberRole = async (userId: string, role: MemberRole) => {
    const current = activeMembers.find((member) => member.userId === userId)
    if (current?.role === role) return
    try {
      await upsertMember.mutateAsync({ credentialId, userId, role })
    } catch (error) {
      toast.error("Couldn't update role", {
        description: getUserFacingErrorMessage(error, ''),
      })
      logger.error('Failed to change member role', error)
    }
  }

  const handleConfirmLeave = async () => {
    await leaveCredential.mutateAsync(credentialId)
    router.push(leaveHref)
  }

  const loadError = roster.error && (
    <SettingsQueryErrorState
      error={roster.error}
      fallback="Couldn't load members"
      isRetrying={roster.isFetching}
      onRetry={() => void roster.refetch()}
    />
  )

  if (isBlockingQueryError(roster)) return loadError
  if (!roster.data) return null

  return (
    <>
      {loadError}
      <SettingsList title='Members'>
        {activeMembers.map((member) => {
          const lockReason = credentialRoleLockReason(member.roleSource)
          const roleLocked =
            member.role === 'admin' &&
            member.roleSource !== 'workspace-admin' &&
            explicitAdminCount <= 1
          const actionDisabled = roleLocked || lockReason !== null
          const actions: RowAction[] =
            member.userId === viewerId
              ? [
                  {
                    label: 'Leave',
                    icon: LogOut,
                    destructive: true,
                    disabled: actionDisabled,
                    disabledReason:
                      lockReason ??
                      (roleLocked ? 'Make someone else an admin before leaving' : undefined),
                    onSelect: () => setIsLeaveConfirmOpen(true),
                  },
                ]
              : isAdmin
                ? [
                    deleteAction(
                      () =>
                        setPendingRemoval({
                          userId: member.userId,
                          name: member.userName || member.userEmail || 'this member',
                        }),
                      { label: 'Remove', disabled: actionDisabled }
                    ),
                  ]
                : []
          return (
            <MemberRow
              key={member.id}
              name={member.userName}
              email={member.userEmail ?? member.userId}
              image={member.userImage}
              role={
                <RoleSelect
                  value={member.role}
                  options={MEMBER_ROLE_OPTIONS}
                  editable={isAdmin && !actionDisabled}
                  lockReason={lockReason}
                  pending={upsertMember.isPending}
                  onChange={(role) => handleChangeMemberRole(member.userId, role as MemberRole)}
                  aria-label={`Role of ${member.userEmail ?? member.userName ?? member.userId}`}
                />
              }
              actions={showActions ? actions : undefined}
            />
          )
        })}
      </SettingsList>

      <ChipConfirmModal
        open={pendingRemoval !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRemoval(null)
        }}
        title='Remove member'
        text={[
          { text: pendingRemoval?.name ?? 'This member', bold: true },
          ' loses access to ',
          { text: credentialName, bold: true },
        ]}
        confirm={{
          label: 'Remove',
          onClick: () =>
            pendingRemoval &&
            removeMember.mutateAsync({ credentialId, userId: pendingRemoval.userId }),
          pendingLabel: 'Removing…',
        }}
      />

      <ChipConfirmModal
        open={isLeaveConfirmOpen}
        onOpenChange={setIsLeaveConfirmOpen}
        title='Leave credential'
        text={[
          'You lose access to ',
          { text: credentialName, bold: true },
          ' until an admin adds you back',
        ]}
        confirm={{
          label: 'Leave',
          onClick: handleConfirmLeave,
          pendingLabel: 'Leaving…',
        }}
      />
    </>
  )
}
