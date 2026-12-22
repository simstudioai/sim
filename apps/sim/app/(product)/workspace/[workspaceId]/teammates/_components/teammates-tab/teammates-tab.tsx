'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { DataTable } from '@sim/emcn/data-display'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import type { MenuAction } from '@sim/emcn/menu'
import { Menu } from '@sim/emcn/menu'
import { SearchField } from '@sim/emcn/search-field'
import { InviteModal } from '@/app/(product)/_components/invite-modal/invite-modal'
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
import { useWorkspaceRole } from '@/app/(product)/_lib/data/workspace-capabilities'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import {
  isWorkspacePermission,
  settleEach,
  WORKSPACE_ROLE_LABELS,
  WORKSPACE_ROLE_OPTIONS,
} from '@/app/(product)/_lib/shared/members'
import { plural } from '@/app/(product)/_lib/shared/plural'
import { reportFailure } from '@/app/(product)/_lib/shared/report-failure'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'

/**
 * Why a member cannot be removed, which differs from why their role is fixed: organization admins
 * hold the workspace through their organization role, and the billing account must be reassigned.
 */
function removalLockReason(member: {
  isOrgAdmin?: boolean
  isBilledAccount?: boolean
}): string | null {
  if (member.isOrgAdmin)
    return 'Organization admins are automatically workspace admins. Change their organization role to remove them'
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

const OWN_ACCESS_REASON = 'You cannot change your own access'
const INVITE_ACCESS_REASON = 'Invites keep the access they were sent with'

function removalTitle(targets: readonly Teammate[]): string {
  if (targets.length === 1)
    return targets[0].invitationId
      ? `Revoke invite for ${targets[0].email}`
      : `Remove ${targets[0].name}`
  return targets.every((teammate) => teammate.invitationId)
    ? `Revoke ${plural(targets.length, 'invite')}`
    : `Remove ${plural(targets.length, 'teammate')}`
}

function removalDescription(targets: readonly Teammate[]): string {
  const invites = targets.filter((teammate) => teammate.invitationId).length
  if (invites === 0) return 'They will lose access to this workspace'
  if (invites === targets.length)
    return invites === 1
      ? 'The invite link will stop working'
      : 'The invite links will stop working'
  return 'Members will lose access to this workspace, and invite links will stop working'
}

interface TeammatesTabProps {
  workspaceId: string
}

/**
 * The workspace's Teammates tab (docs/platform-brief.md L625–629): its members and pending invites
 * in the credential Access tab's DataTable, each member's role chosen in their row, a selection
 * removed or given new access together under each row's own guards, and Invite ending the
 * toolbar. The list is read and searched on the server a page at a time, and the table windows its
 * rows, so a workspace of thousands scrolls as one long list.
 */
export function TeammatesTab({ workspaceId }: TeammatesTabProps) {
  const hrefFor = usePlatformHref()
  const scope = useSurfaceScope()
  const { copy } = useClipboard()
  const { billingEnabled } = useDeploymentShape()
  const list = useTeammateList(workspaceId)
  const [inviting, setInviting] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [removing, setRemoving] = useState<readonly Teammate[] | null>(null)
  const host = useWorkspaceHostContextQuery(workspaceId)
  const viewerId = useSession().data?.user?.id
  const { data: workspaces } = useWorkspacesQuery()
  const { canAdmin: canManage } = useWorkspaceRole(workspaceId)
  const { inviteDisabledReason, isInvitationsDisabled } = useWorkspaceInvitePolicy(workspaceId)
  const inviteBlockedReason = isInvitationsDisabled
    ? (inviteDisabledReason ?? 'Invitations are turned off for this workspace')
    : null
  const resendInvitation = useResendWorkspaceInvitation()
  const cancelInvitation = useCancelWorkspaceInvitation()
  const removeMember = useRemoveWorkspaceMember()
  const updatePermissions = useUpdateWorkspacePermissions()

  const hostContext = host.data
  const workspace = workspaces?.find((candidate) => candidate.id === workspaceId)
  const organizationId = workspace?.organizationId ?? null

  const teammates = list.teammates.map(toTeammate)
  const isViewer = (teammate: Teammate) => Boolean(teammate.userId) && teammate.userId === viewerId
  /** Why Remove access cannot take this teammate, with the row's own guards; null when it can. */
  const removalBlock = (teammate: Teammate) =>
    isViewer(teammate) ? OWN_ACCESS_REASON : teammate.removalLockReason
  /** Why Change access cannot take this teammate; null when it can. */
  const accessBlock = (teammate: Teammate) =>
    !teammate.userId
      ? INVITE_ACCESS_REASON
      : isViewer(teammate)
        ? OWN_ACCESS_REASON
        : teammate.lockReason
  const selectable = (teammate: Teammate) =>
    removalBlock(teammate) === null || accessBlock(teammate) === null
  const chosen = new Set(selectedIds)
  const selected = teammates.filter((teammate) => chosen.has(teammate.key) && selectable(teammate))
  const removalBlocked = selected.map(removalBlock).find((reason) => reason !== null) ?? undefined
  const accessBlocked = selected.map(accessBlock).find((reason) => reason !== null) ?? undefined
  const revokingOnly = removing?.every((teammate) => Boolean(teammate.invitationId))

  function changeAccess(permissions: WorkspacePermission) {
    const updates = selected.flatMap(({ userId, role }) =>
      userId && role !== permissions ? [{ userId, permissions }] : []
    )
    setSelectedIds([])
    // The mutation raises its own failure toast, with the server's reason.
    if (updates.length) updatePermissions.mutate({ workspaceId, updates })
  }

  /**
   * Removes a few at a time; on a partial failure the confirm stays open on whoever is left, with
   * the first reason.
   */
  async function removeTeammates(targets: readonly Teammate[]) {
    const { failed, reason } = await settleEach(targets, ({ invitationId, userId }) =>
      invitationId
        ? cancelInvitation.mutateAsync({ invitationId, workspaceId })
        : userId
          ? removeMember.mutateAsync({ userId, workspaceId })
          : Promise.resolve()
    )
    const removed = new Set(
      targets.filter((target) => !failed.includes(target)).map(({ key }) => key)
    )
    setSelectedIds((current) => current.filter((key) => !removed.has(key)))
    if (reason === null) return
    setRemoving(failed)
    throw new Error(
      targets.length === 1
        ? reason
        : `Couldn't remove ${failed.length} of ${targets.length}. ${reason}`
    )
  }

  const rowActions = (teammate: Teammate): MenuAction[] => {
    const { invitationId, token, userId } = teammate
    const copyEmail: MenuAction = {
      id: 'copy-email',
      label: 'Copy email',
      icon: 'I006',
      onSelect: () => void copy(teammate.email),
    }
    if (canManage && invitationId)
      return [
        copyEmail,
        {
          id: 'copy-link',
          label: 'Copy invite link',
          icon: 'I006',
          disabled: !token,
          onSelect: () => {
            if (token) void copy(`${window.location.origin}/invite/${invitationId}?token=${token}`)
          },
        },
        {
          id: 'resend',
          label: 'Resend invite',
          icon: 'I065',
          onSelect: () =>
            void reportFailure(
              resendInvitation.mutateAsync({ invitationId, workspaceId }),
              "Couldn't resend the invite"
            ),
        },
        {
          id: 'revoke',
          label: 'Revoke invite',
          icon: 'I105',
          destructive: true,
          separatorBefore: true,
          onSelect: () => setRemoving([teammate]),
        },
      ]
    if (canManage && userId && userId !== viewerId)
      return [
        copyEmail,
        {
          id: 'remove',
          label: 'Remove',
          icon: 'I105',
          destructive: true,
          separatorBefore: true,
          disabled: teammate.removalLockReason !== null,
          disabledReason: teammate.removalLockReason ?? undefined,
          onSelect: () => setRemoving([teammate]),
        },
      ]
    return [copyEmail]
  }

  // Invite says plainly when it cannot run; where a plan limit closes it, the plans take its place.
  const inviteControl = !canManage ? null : isInvitationsDisabled &&
    billingEnabled &&
    inviteDisabledReason ? (
    <Button
      iconLeft='I030'
      href={hrefFor(surfaceHref(scope, '/settings/billing/plans?reason=seats'))}
    >
      View plans
    </Button>
  ) : (
    <Button
      iconLeft='invite'
      disabled={isInvitationsDisabled}
      disabledReason={inviteBlockedReason ?? undefined}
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
        bounded
        rowActions
        virtualized
        loadMore={list.loadMore}
        empty={
          list.status === 'pending' ? '' : list.term ? 'No matching teammates' : 'No teammates yet'
        }
        search={
          <SearchField
            variant='quiet'
            label='Search teammates'
            placeholder='Search teammates…'
            value={list.search}
            onValueChange={(search) => {
              setSelectedIds([])
              list.setSearch(search)
            }}
          />
        }
        toolbarEnd={inviteControl}
        columns={[
          { key: 'person', label: 'Name', kind: 'text', primary: true, width: 'regular' },
          { key: 'email', label: 'Email', kind: 'text', dropOrder: 1 },
          { key: 'role', label: 'Access', kind: 'status' },
        ]}
        selection={
          canManage
            ? {
                selectedIds: selected.map((teammate) => teammate.key),
                onChange: setSelectedIds,
                rowLabel: (row) => String(row.values.person ?? ''),
                actions: (
                  <>
                    <Menu
                      label='Change access'
                      icon={null}
                      triggerSize='default'
                      disabled={accessBlocked !== undefined}
                      disabledReason={accessBlocked}
                      actions={WORKSPACE_ROLE_OPTIONS.map(({ value, label }) => ({
                        id: value,
                        label,
                        onSelect: () => changeAccess(value),
                      }))}
                    />
                    <Button
                      iconLeft='I105'
                      variant='destructive'
                      disabled={removalBlocked !== undefined}
                      disabledReason={removalBlocked}
                      onClick={() => setRemoving(selected)}
                    >
                      Remove access
                    </Button>
                  </>
                ),
              }
            : undefined
        }
        rows={teammates.map((teammate) => {
          const email = teammate.external ? `${teammate.email} · External` : teammate.email
          const editable =
            Boolean(teammate.userId) &&
            canManage &&
            teammate.userId !== viewerId &&
            teammate.lockReason === null
          return {
            id: teammate.key,
            values: { person: teammate.name, email, role: WORKSPACE_ROLE_LABELS[teammate.role] },
            selectionDisabled: !selectable(teammate),
            selectionDisabledReason: removalBlock(teammate) ?? accessBlock(teammate) ?? undefined,
            cells: {
              person: <PersonCell name={teammate.name} image={teammate.image} detail={email} />,
              email: <DetailCell text={email} />,
              role: teammate.userId ? (
                <RoleCell>
                  <Menu
                    label={`Workspace access for ${teammate.name}`}
                    triggerSize='default'
                    options={WORKSPACE_ROLE_OPTIONS}
                    value={teammate.role}
                    disabled={!editable}
                    disabledReason={
                      teammate.lockReason ??
                      (teammate.userId === viewerId
                        ? 'You cannot change your own access'
                        : 'Only workspace admins can change access')
                    }
                    onValueChange={(next) => {
                      if (!teammate.userId || !isWorkspacePermission(next)) return
                      if (next === teammate.role) return
                      // The mutation raises its own failure toast, with the server's reason.
                      updatePermissions.mutate({
                        workspaceId,
                        updates: [{ userId: teammate.userId, permissions: next }],
                      })
                    }}
                  />
                </RoleCell>
              ) : (
                <DetailCell
                  text='Invited'
                  reason={`Invited with ${WORKSPACE_ROLE_LABELS[teammate.role]} access`}
                />
              ),
            },
            menu: {
              label: 'Teammate actions',
              actions: () => rowActions(teammate),
            },
          }
        })}
      />
      <AlertDialog
        target={removing}
        onClose={() => setRemoving(null)}
        title={removalTitle}
        description={removalDescription}
        confirmLabel={revokingOnly ? 'Revoke' : 'Remove'}
        pendingLabel={revokingOnly ? 'Revoking…' : 'Removing…'}
        onConfirm={removeTeammates}
      />
      {inviting && canManage && (
        <InviteModal
          open
          onOpenChange={setInviting}
          organizationId={organizationId}
          workspace={{ id: workspaceId, name: workspace?.name ?? 'Workspace' }}
          isOrganizationAdmin={Boolean(
            organizationId &&
              hostContext?.hostOrganizationId === organizationId &&
              hostContext.viewer.isHostOrganizationAdmin
          )}
          disabledReason={inviteBlockedReason}
        />
      )}
    </LiveWorkspacePage>
  )
}
