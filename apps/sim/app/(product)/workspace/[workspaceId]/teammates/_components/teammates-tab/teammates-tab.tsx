'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { DataTable } from '@sim/emcn/data-display'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import type { MenuAction } from '@sim/emcn/menu'
import { Menu } from '@sim/emcn/menu'
import { SearchField } from '@sim/emcn/search-field'
import {
  DetailCell,
  PersonCell,
  RoleCell,
} from '@/app/(product)/_components/people-cells/people-cells'
import { LiveWorkspacePage } from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import type { WorkspaceRead } from '@/app/(product)/_components/workspace/workspace-session/model'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import {
  useCancelWorkspaceInvitation,
  useDeploymentShape,
  useRemoveWorkspaceMember,
  useResendWorkspaceInvitation,
  useSession,
  useTeammateList,
  useUpdateWorkspacePermissions,
  useWorkspaceHostContextQuery,
  useWorkspaceInvitePolicy,
  useWorkspacesQuery,
  type WorkspacePermission,
  type WorkspaceTeammate,
  workspaceRoleLockReason,
} from '@/app/(product)/_lib/data/teammates'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { reportFailure } from '@/app/(product)/_lib/shared/report-failure'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import { InviteTeammatesModal } from '@/app/(product)/workspace/[workspaceId]/teammates/_components/invite-teammates-modal/invite-teammates-modal'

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

function toTeammate(teammate: WorkspaceTeammate): Teammate {
  if (teammate.kind === 'invitation')
    return {
      key: teammate.invitationId,
      email: teammate.email,
      name: teammate.email,
      role: teammate.permissionType,
      external: teammate.isExternal,
      invitationId: teammate.invitationId,
      token: teammate.token,
      lockReason: null,
      removalLockReason: null,
    }
  return {
    key: teammate.userId,
    email: teammate.email,
    name: teammate.name ?? teammate.email,
    image: teammate.image ?? undefined,
    role: teammate.permissionType,
    external: teammate.isExternal,
    userId: teammate.userId,
    lockReason: workspaceRoleLockReason(teammate.roleSource, {
      isBilledAccount: teammate.isBilledAccount,
    }),
    removalLockReason: removalLockReason(teammate),
  }
}

interface TeammatesTabProps {
  workspaceId: string
}

/**
 * The workspace's Teammates tab (docs/platform-brief.md L625–629): its members and pending invites
 * in the credential Access tab's DataTable, each member's role chosen in their row, and Invite
 * ending the toolbar. The list is read and searched on the server a page at a time, and the table
 * windows its rows, so a workspace of thousands scrolls as one long list.
 */
export function TeammatesTab({ workspaceId }: TeammatesTabProps) {
  const hrefFor = usePlatformHref()
  const scope = useSurfaceScope()
  const { copy } = useClipboard()
  const { billingEnabled } = useDeploymentShape()
  const list = useTeammateList(workspaceId)
  const [inviting, setInviting] = useState(false)
  const [removing, setRemoving] = useState<{ userId: string; name: string } | null>(null)
  const [revoking, setRevoking] = useState<{ invitationId: string; email: string } | null>(null)
  const host = useWorkspaceHostContextQuery(workspaceId)
  const viewerId = useSession().data?.user?.id
  const { data: workspaces } = useWorkspacesQuery()
  const { inviteDisabledReason, isInvitationsDisabled } = useWorkspaceInvitePolicy(workspaceId)
  const resendInvitation = useResendWorkspaceInvitation()
  const cancelInvitation = useCancelWorkspaceInvitation()
  const removeMember = useRemoveWorkspaceMember()
  const updatePermissions = useUpdateWorkspacePermissions()

  const hostContext = host.data
  const canManage = hostContext?.viewer.permission === 'admin'
  const workspace = workspaces?.find((candidate) => candidate.id === workspaceId)
  const organizationId = workspace?.organizationId ?? null

  const teammates = list.teammates.map(toTeammate)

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

  const read: WorkspaceRead | undefined =
    list.status === 'error'
      ? {
          status: 'error',
          message: 'Teammates could not be loaded.',
          retrying: list.retrying,
          onRetry: list.retry,
        }
      : undefined

  return (
    <LiveWorkspacePage workspaceId={workspaceId} current='teammates' read={read} table>
      <DataTable
        title='Teammates'
        titleHidden
        rowActions
        virtualized
        loadMore={list.loadMore}
        empty={list.term ? 'No matching teammates' : 'No teammates yet'}
        toolbar={
          <SearchField
            variant='quiet'
            label='Search teammates'
            placeholder='Search teammates…'
            value={list.search}
            onValueChange={list.setSearch}
          />
        }
        toolbarEnd={inviteControl}
        columns={[
          { key: 'person', label: 'Name', kind: 'text', primary: true, width: 'regular' },
          { key: 'email', label: 'Email', kind: 'text', showFrom: 'compact' },
          { key: 'role', label: 'Role', kind: 'status', width: 'compact' },
        ]}
        rows={teammates.map((teammate) => {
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
              person: <PersonCell name={teammate.name} image={teammate.image} detail={email} />,
              email: <DetailCell text={email} />,
              role: teammate.userId ? (
                <RoleCell>
                  <Menu
                    label={`Workspace access for ${teammate.name}`}
                    triggerSize='default'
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
                </RoleCell>
              ) : (
                <DetailCell
                  text='Invited'
                  reason={`Invited with ${ROLE_LABEL[teammate.role]} access`}
                />
              ),
            },
            menu: {
              label: `Actions for ${teammate.name}`,
              actions: () => rowActions(teammate),
            },
          }
        })}
      />
      <AlertDialog
        target={removing}
        onClose={() => setRemoving(null)}
        title={({ name }) => `Remove ${name}`}
        description='They will lose access to this workspace.'
        confirmLabel='Remove'
        pendingLabel='Removing…'
        onConfirm={({ userId }) => removeMember.mutateAsync({ userId, workspaceId })}
      />
      <AlertDialog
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
