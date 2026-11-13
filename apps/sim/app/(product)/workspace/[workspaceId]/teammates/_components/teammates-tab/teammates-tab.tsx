'use client'

import { useState } from 'react'
import { Avatar } from '@sim/emcn/avatar'
import { Button } from '@sim/emcn/button'
import { DataTable, TableLabel } from '@sim/emcn/data-display'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import type { MenuAction } from '@sim/emcn/menu/action-menu'
import { ChoiceMenu } from '@sim/emcn/menu/choice-menu'
import { ConfirmDialog } from '@sim/emcn/modal/confirm-dialog'
import { OverflowText } from '@sim/emcn/overflow-text'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { Tooltip } from '@sim/emcn/tooltip'
import { getErrorMessage } from '@sim/utils/errors'
import { LiveWorkspacePage } from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import type { WorkspaceRead } from '@/app/(product)/_components/workspace/workspace-session/model'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import {
  useCancelWorkspaceInvitation,
  useDeploymentShape,
  usePendingInvitations,
  useRemoveWorkspaceMember,
  useResendWorkspaceInvitation,
  useSettingsSearch,
  useUpdateWorkspacePermissions,
  useWorkspaceHostContextQuery,
  useWorkspaceInvitePolicy,
  useWorkspacePermissionsQuery,
  useWorkspacesQuery,
  type WorkspacePermission,
  workspaceRoleLockReason,
} from '@/app/(product)/_lib/data/teammates'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { reportFailure } from '@/app/(product)/_lib/shared/report-failure'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import { InviteTeammatesModal } from '@/app/(product)/workspace/[workspaceId]/teammates/_components/invite-teammates-modal/invite-teammates-modal'
import styles from '@/app/(product)/workspace/[workspaceId]/teammates/_components/teammates-tab/teammates-tab.module.css'

const ROLES = [
  { value: 'read', label: 'Read' },
  { value: 'write', label: 'Write' },
  { value: 'admin', label: 'Admin' },
] as const

const ROLE_LABEL: Record<WorkspacePermission, string> = {
  read: 'Read',
  write: 'Write',
  admin: 'Admin',
}

function toPermission(value: string): WorkspacePermission {
  return value === 'admin' || value === 'read' ? value : 'write'
}

/**
 * Why a member cannot be removed, which differs from why their role is fixed: organization admins
 * hold the workspace through their organization role, and the billing account must be reassigned.
 */
function removalLockReason(member: {
  isOrgAdmin?: boolean
  isBilledAccount?: boolean
}): string | null {
  if (member.isOrgAdmin)
    return 'Organization admins are automatically workspace admins. Change their organization role to remove them.'
  if (member.isBilledAccount)
    return 'Reassign billing before removing the workspace billing account'
  return null
}

interface Teammate {
  key: string
  email: string
  name: string
  image?: string
  role: WorkspacePermission
  external: boolean
  /** Set for a member; absent for a pending invitation. */
  userId?: string
  invitationId?: string
  token?: string
  lockReason: string | null
  removalLockReason: string | null
}

interface TeammatesTabProps {
  workspaceId: string
}

/**
 * The workspace's Teammates tab (docs/platform-brief.md L625–629): its members and pending invites
 * in the credential Access tab's DataTable, each member's role chosen in their row, and Invite
 * ending the toolbar.
 */
export function TeammatesTab({ workspaceId }: TeammatesTabProps) {
  const hrefFor = usePlatformHref()
  const scope = useSurfaceScope()
  const { copy } = useClipboard()
  const { billingEnabled } = useDeploymentShape()
  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const [inviting, setInviting] = useState(false)
  const [removing, setRemoving] = useState<{ userId: string; name: string } | null>(null)
  const [revoking, setRevoking] = useState<{ invitationId: string; email: string } | null>(null)
  const host = useWorkspaceHostContextQuery(workspaceId)
  const permissions = useWorkspacePermissionsQuery(workspaceId)
  const invitations = usePendingInvitations(workspaceId)
  const { data: workspaces } = useWorkspacesQuery()
  const { inviteDisabledReason, isInvitationsDisabled } = useWorkspaceInvitePolicy(workspaceId)
  const resendInvitation = useResendWorkspaceInvitation()
  const cancelInvitation = useCancelWorkspaceInvitation()
  const removeMember = useRemoveWorkspaceMember()
  const updatePermissions = useUpdateWorkspacePermissions()

  const hostContext = host.data
  const canManage = hostContext?.viewer.permission === 'admin'
  const viewerId = permissions.data?.viewer?.userId
  const workspace = workspaces?.find((candidate) => candidate.id === workspaceId)
  const organizationId = workspace?.organizationId ?? null

  const teammates: Teammate[] = [
    ...(permissions.data?.users ?? []).map((member) => ({
      key: member.userId,
      email: member.email,
      name: member.name ?? member.email,
      image: member.image ?? undefined,
      role: member.permissionType,
      external: member.isExternal,
      userId: member.userId,
      lockReason: workspaceRoleLockReason(member.roleSource, {
        isBilledAccount: member.isBilledAccount,
      }),
      removalLockReason: removalLockReason(member),
    })),
    ...(invitations.data ?? []).map((invitation) => ({
      key: invitation.invitationId ?? invitation.email,
      email: invitation.email,
      name: invitation.email,
      role: invitation.permissionType,
      external: invitation.isExternal,
      invitationId: invitation.invitationId,
      token: invitation.token,
      lockReason: null,
      removalLockReason: null,
    })),
  ]
  const term = searchTerm.trim().toLowerCase()
  const visible = term
    ? teammates.filter(
        (teammate) =>
          teammate.email.toLowerCase().includes(term) || teammate.name.toLowerCase().includes(term)
      )
    : teammates

  const rowActions = (teammate: Teammate): MenuAction[] => {
    const { invitationId, token, userId } = teammate
    const actions: MenuAction[] = [
      { id: 'copy-email', label: 'Copy email', onSelect: () => void copy(teammate.email) },
    ]
    if (canManage && invitationId) {
      actions.push(
        {
          id: 'resend',
          label: 'Resend invite',
          onSelect: () =>
            void reportFailure(
              resendInvitation.mutateAsync({ invitationId, workspaceId }),
              "Couldn't resend the invite"
            ),
        },
        {
          id: 'copy-link',
          label: 'Copy invite link',
          disabled: !token,
          onSelect: () => {
            if (token) void copy(`${window.location.origin}/invite/${invitationId}?token=${token}`)
          },
        },
        {
          id: 'revoke',
          label: 'Revoke invite',
          destructive: true,
          separatorBefore: true,
          onSelect: () => setRevoking({ invitationId, email: teammate.email }),
        }
      )
    }
    if (canManage && userId && userId !== viewerId) {
      actions.push({
        id: 'remove',
        label: 'Remove',
        destructive: true,
        separatorBefore: true,
        disabled: teammate.removalLockReason !== null,
        disabledReason: teammate.removalLockReason ?? undefined,
        onSelect: () => setRemoving({ userId, name: teammate.name }),
      })
    }
    return actions
  }

  // Invite says plainly when it cannot run; where a plan limit closes it, the plans take its place.
  const inviteControl = !canManage ? null : isInvitationsDisabled &&
    billingEnabled &&
    inviteDisabledReason ? (
    <Button
      variant='outline'
      href={hrefFor(surfaceHref(scope, '/settings/billing/plans?reason=seats'))}
    >
      View plans
    </Button>
  ) : (
    <Button
      variant='outline'
      disabled={isInvitationsDisabled}
      disabledReason={inviteDisabledReason ?? 'Invitations are turned off for this workspace'}
      onClick={() => setInviting(true)}
    >
      Invite
    </Button>
  )

  const read: WorkspaceRead | undefined = permissions.isError
    ? {
        status: 'error',
        message: 'Teammates could not be loaded.',
        retrying: permissions.isFetching,
        onRetry: () => void permissions.refetch(),
      }
    : undefined

  return (
    <LiveWorkspacePage workspaceId={workspaceId} current='teammates' read={read} table>
      {invitations.isError && (
        <FailureNotice
          message={getErrorMessage(invitations.error, 'Couldn’t load pending invites')}
          retrying={invitations.isFetching}
          onRetry={() => void invitations.refetch()}
        />
      )}
      <DataTable
        title='Teammates'
        titleHidden
        rowActions
        empty={term ? 'No matching teammates' : 'No teammates yet'}
        toolbar={
          <SearchField
            variant='quiet'
            label='Search teammates'
            placeholder='Search teammates…'
            value={searchTerm}
            onValueChange={setSearchTerm}
          />
        }
        toolbarEnd={inviteControl}
        columns={[
          { key: 'person', label: 'Name', kind: 'text', primary: true, width: 'regular' },
          { key: 'email', label: 'Email', kind: 'text', showFrom: 'compact' },
          { key: 'role', label: 'Role', kind: 'status', width: 'compact' },
        ]}
        rows={(permissions.isPending ? [] : visible).map((teammate) => {
          const email = teammate.external ? `${teammate.email} · External` : teammate.email
          const editable =
            Boolean(teammate.userId) &&
            canManage &&
            teammate.userId !== viewerId &&
            teammate.lockReason === null
          return {
            id: teammate.key,
            values: { person: teammate.name, email, role: ROLE_LABEL[teammate.role] },
            cells: {
              person: (
                <TableLabel
                  leading={<Avatar name={teammate.name} src={teammate.image} size='inline' />}
                  compactDetail={email}
                >
                  {teammate.name}
                </TableLabel>
              ),
              email: (
                <span className={styles.detail}>
                  <OverflowText text={email}>{email}</OverflowText>
                </span>
              ),
              role: teammate.userId ? (
                <span className={styles.role}>
                  <ChoiceMenu
                    label={`Workspace access for ${teammate.name}`}
                    size='default'
                    options={ROLES}
                    value={teammate.role}
                    disabled={!editable}
                    disabledReason={
                      teammate.lockReason ??
                      (teammate.userId === viewerId
                        ? 'You cannot change your own access.'
                        : 'Only workspace admins can change access.')
                    }
                    onValueChange={(next) => {
                      const role = toPermission(next)
                      if (!teammate.userId || role === teammate.role) return
                      void reportFailure(
                        updatePermissions.mutateAsync({
                          workspaceId,
                          updates: [{ userId: teammate.userId, permissions: role }],
                        }),
                        "Couldn't change workspace access"
                      )
                    }}
                  />
                </span>
              ) : (
                <Tooltip label={`Invited with ${ROLE_LABEL[teammate.role]} access`}>
                  <span className={styles.detail}>Invited</span>
                </Tooltip>
              ),
            },
            menu: {
              label: `Actions for ${teammate.name}`,
              actions: () => rowActions(teammate),
            },
          }
        })}
      />
      <ConfirmDialog
        target={removing}
        onClose={() => setRemoving(null)}
        title={({ name }) => `Remove ${name}`}
        description='They will lose access to this workspace.'
        confirmLabel='Remove'
        pendingLabel='Removing…'
        onConfirm={({ userId }) => removeMember.mutateAsync({ userId, workspaceId })}
      />
      <ConfirmDialog
        target={revoking}
        onClose={() => setRevoking(null)}
        title='Revoke invite'
        description={({ email }) => `The invite sent to ${email} will stop working.`}
        confirmLabel='Revoke'
        pendingLabel='Revoking…'
        onConfirm={({ invitationId }) =>
          cancelInvitation.mutateAsync({ invitationId, workspaceId })
        }
      />
      {inviting && canManage && (
        <InviteTeammatesModal
          workspaceId={workspaceId}
          workspaceName={workspace?.name ?? 'Workspace'}
          organizationId={organizationId}
          inviteDisabledReason={inviteDisabledReason}
          isOrganizationAdmin={Boolean(
            organizationId &&
              hostContext?.hostOrganizationId === organizationId &&
              hostContext.viewer.isHostOrganizationAdmin
          )}
          onClose={() => setInviting(false)}
        />
      )}
    </LiveWorkspacePage>
  )
}
