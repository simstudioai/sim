'use client'

import { useCallback, useMemo, useState } from 'react'
import { ChipConfirmModal, EmptyLine, toast } from '@sim/emcn'
import { UserPlus } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import { useQueryClient } from '@tanstack/react-query'
import { useParams, useRouter } from 'next/navigation'
import {
  workspaceMemberRemovalLockReason,
  workspaceRoleLockReason,
  type WorkspaceRoleSource,
} from '@/components/permissions'
import { canMutateWorkspaceSettingsSection } from '@/components/settings/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { WorkspacePermission } from '@/lib/api/contracts/workspaces'
import { buildUpgradeHref } from '@/lib/billing/upgrade-reasons'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { InviteModal } from '@/app/workspace/[workspaceId]/components/invite-modal'
import { copyLinkAction, deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { MemberRow } from '@/app/workspace/[workspaceId]/settings/components/member-row'
import type { RowAction } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import {
  useWorkspaceInvitationActions,
  WORKSPACE_ROLE_OPTIONS,
} from '@/app/workspace/[workspaceId]/settings/components/team-management/components/role-controls'
import { RoleSelect } from '@/app/workspace/[workspaceId]/settings/components/team-management/components/role-select/role-select'
import { CurrentWorkspaceBudget } from '@/app/workspace/[workspaceId]/settings/components/teammates/components/current-workspace-budget/current-workspace-budget'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import {
  usePendingInvitations,
  useRemoveWorkspaceMember,
  useUpdateWorkspacePermissions,
} from '@/hooks/queries/invitations'
import { prefetchUpgradeBillingData } from '@/hooks/queries/subscription'
import {
  prefetchWorkspaceSettings,
  useWorkspacePermissionsQuery,
  useWorkspacesQuery,
} from '@/hooks/queries/workspace'
import { useWorkspaceInvitePolicy } from '@/hooks/use-workspace-invite-policy'

interface Teammate {
  key: string
  email: string
  name: string
  image: string | null
  role: WorkspacePermission
  status: string
  isPending: boolean
  userId?: string
  invitationId?: string
  token?: string
  roleSource?: WorkspaceRoleSource
  isOrgAdmin?: boolean
  isBilledAccount?: boolean
}

/**
 * Marks collaborators who hold this workspace without belonging to its
 * organization. Shown on the status line rather than the role chip, which
 * carries the workspace permission — a separate axis from membership.
 */
function withExternalLabel(status: string, isExternal: boolean | undefined): string {
  return isExternal ? `${status} \u00b7 External` : status
}

/** Display order: names compare as people read them, so `Teammate 9` precedes `Teammate 10`. */
const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function copyInviteLink(invitationId: string, token: string) {
  void navigator.clipboard.writeText(
    `${window.location.origin}/invite/${invitationId}?token=${token}`
  )
  toast.success('Invite link copied')
}

export function Teammates() {
  const params = useParams()
  const workspaceId = (params?.workspaceId as string) || ''

  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const { billingEnabled } = useDeploymentShape()
  const [isInviteModalOpen, setIsInviteModalOpen] = useState(false)

  const permissionsQuery = useWorkspacePermissionsQuery(workspaceId)
  const {
    isPending: permissionsLoading,
    error: permissionsError,
    isFetching: permissionsFetching,
    refetch: refetchPermissions,
  } = permissionsQuery
  const permissions = isBlockingQueryError(permissionsQuery) ? undefined : permissionsQuery.data
  const invitationsQuery = usePendingInvitations(workspaceId)
  const invitations = isBlockingQueryError(invitationsQuery) ? undefined : invitationsQuery.data
  const workspacesQuery = useWorkspacesQuery()
  const workspaces = isBlockingQueryError(workspacesQuery) ? undefined : workspacesQuery.data

  const router = useRouter()
  const queryClient = useQueryClient()
  const { inviteDisabledReason, isInvitationsDisabled } = useWorkspaceInvitePolicy(workspaceId)

  const removeMember = useRemoveWorkspaceMember()
  const [pendingRemoval, setPendingRemoval] = useState<{ id: string; name: string } | null>(null)
  const updatePermissions = useUpdateWorkspacePermissions()

  const viewer = permissions?.viewer
  const canManage = canMutateWorkspaceSettingsSection('teammates', {
    canEdit: viewer?.permissionType === 'write' || viewer?.permissionType === 'admin',
    canAdmin: Boolean(viewer?.isAdmin),
  })

  const activeWorkspace = workspaces?.find((workspace) => workspace.id === workspaceId)
  const invitationActions = useWorkspaceInvitationActions(activeWorkspace?.organizationId ?? null)

  const upgradeHref = buildUpgradeHref(workspaceId, 'seats')
  /** Only the billed user can act on an upgrade; everyone else gets the reason on a disabled chip. */
  const inviteOpensUpgrade =
    isInvitationsDisabled && billingEnabled && Boolean(activeWorkspace?.inviteUpgradeRequired)
  const inviteBlocked = isInvitationsDisabled && !inviteOpensUpgrade

  /**
   * Warm the Upgrade route bundle and the queries it gates on, so a gated
   * invite click lands on cached data instead of a loading state.
   */
  const prefetchUpgrade = useCallback(() => {
    router.prefetch(upgradeHref)
    prefetchUpgradeBillingData(queryClient)
    prefetchWorkspaceSettings(queryClient, workspaceId)
  }, [router, queryClient, upgradeHref, workspaceId])

  const handleInvite = () => {
    if (inviteOpensUpgrade) {
      router.push(upgradeHref)
      return
    }
    if (inviteBlocked) return
    setIsInviteModalOpen(true)
  }

  const teammates = useMemo<Teammate[]>(() => {
    const members: Teammate[] = (permissions?.users ?? []).map((member) => ({
      key: member.userId,
      email: member.email,
      name: member.name || member.email,
      image: member.image,
      role: member.permissionType,
      status: withExternalLabel(
        `Joined ${formatDate(new Date(member.joinedAt))}`,
        member.isExternal
      ),
      isPending: false,
      userId: member.userId,
      roleSource: member.roleSource,
      isOrgAdmin: member.isOrgAdmin,
      isBilledAccount: member.isBilledAccount,
    }))

    const pending: Teammate[] = (invitations ?? []).map((invitation) => ({
      key: invitation.invitationId ?? invitation.email,
      email: invitation.email,
      name: invitation.email,
      image: null,
      role: invitation.permissionType,
      status: withExternalLabel('Invite pending', invitation.isExternal),
      isPending: true,
      invitationId: invitation.invitationId,
      token: invitation.token,
    }))

    const viewerId = permissions?.viewer?.userId
    members.sort(
      (a, b) =>
        Number(b.userId === viewerId) - Number(a.userId === viewerId) ||
        nameCollator.compare(a.name, b.name)
    )
    pending.sort((a, b) => nameCollator.compare(a.email, b.email))
    return [...members, ...pending]
  }, [permissions, invitations])

  const filteredTeammates = useMemo(() => {
    const query = searchTerm.trim().toLowerCase()
    if (!query) return teammates
    return teammates.filter(
      (teammate) =>
        teammate.email.toLowerCase().includes(query) || teammate.name.toLowerCase().includes(query)
    )
  }, [teammates, searchTerm])

  const showNoResults = filteredTeammates.length === 0

  const handleRoleChange = (teammate: Teammate, role: WorkspacePermission) => {
    if (!teammate.userId || role === teammate.role) return
    updatePermissions.mutate({
      workspaceId,
      updates: [{ userId: teammate.userId, permissions: role }],
    })
  }

  return (
    <>
      <SettingsPanel
        search={{
          value: searchTerm,
          onChange: setSearchTerm,
          placeholder: 'Search teammates…',
        }}
        actions={
          canManage
            ? [
                {
                  label: 'Invite',
                  icon: UserPlus,
                  variant: 'primary',
                  onSelect: handleInvite,
                  disabled: inviteBlocked,
                  disabledReason: inviteBlocked ? (inviteDisabledReason ?? undefined) : undefined,
                  onPrefetch: inviteOpensUpgrade ? prefetchUpgrade : undefined,
                },
              ]
            : []
        }
      >
        <CurrentWorkspaceBudget workspaceId={workspaceId} />
        {permissionsError && (
          <SettingsQueryErrorState
            error={permissionsError}
            fallback="Couldn't load teammates"
            isRetrying={permissionsFetching}
            onRetry={() => void refetchPermissions()}
          />
        )}
        {invitationsQuery.error && (
          <SettingsQueryErrorState
            error={invitationsQuery.error}
            fallback="Couldn't load teammates"
            isRetrying={invitationsQuery.isFetching}
            onRetry={() => void invitationsQuery.refetch()}
          />
        )}
        {permissionsLoading || !permissions ? null : showNoResults && searchTerm.trim() ? (
          <EmptyLine>No matching teammates</EmptyLine>
        ) : (
          <SettingsList title='People' empty='No teammates yet'>
            {filteredTeammates.map((teammate) => {
              const lockReason = teammate.isPending
                ? null
                : workspaceRoleLockReason(teammate.roleSource, {
                    isBilledAccount: teammate.isBilledAccount,
                  })
              /**
               * Removal is refused for a different set than the role control locks,
               * so it carries its own reason — and stays visible-but-disabled rather
               * than hidden, so the row explains the derived access instead of
               * leaving an Admin who cannot be acted on.
               */
              const removalLockReason = teammate.isPending
                ? null
                : workspaceMemberRemovalLockReason({
                    isOrgAdmin: teammate.isOrgAdmin,
                    isBilledAccount: teammate.isBilledAccount,
                  })

              /**
               * Invite rows share the people lists' set (Resend invite, then Revoke in the ⋯), plus
               * Copy invite link when the link exists, since it is not on screen.
               */
              const { invitationId: inviteId, token: inviteToken, userId } = teammate
              const actions: RowAction[] = []
              if (teammate.isPending && inviteId) {
                actions.push(...invitationActions.actions(inviteId, workspaceId, teammate.email))
                if (inviteToken) {
                  actions.push(
                    copyLinkAction(
                      () => copyInviteLink(inviteId, inviteToken),
                      undefined,
                      'Copy invite link'
                    )
                  )
                }
              } else if (!teammate.isPending && userId && userId !== viewer?.userId) {
                actions.push(
                  deleteAction(
                    () => setPendingRemoval({ id: userId, name: teammate.name || teammate.email }),
                    {
                      label: 'Remove',
                      disabled: removalLockReason !== null,
                      disabledReason: removalLockReason ?? undefined,
                    }
                  )
                )
              }

              return (
                <MemberRow
                  key={teammate.key}
                  name={teammate.name}
                  email={teammate.email}
                  image={teammate.image}
                  status={teammate.status}
                  role={
                    <RoleSelect
                      value={teammate.role}
                      options={WORKSPACE_ROLE_OPTIONS}
                      editable={
                        !teammate.isPending && canManage && teammate.userId !== viewer?.userId
                      }
                      lockReason={lockReason}
                      pending={updatePermissions.isPending}
                      onChange={(role) => handleRoleChange(teammate, role as WorkspacePermission)}
                      aria-label={`Role of ${teammate.email}`}
                    />
                  }
                  actions={canManage ? actions : undefined}
                />
              )
            })}
          </SettingsList>
        )}
      </SettingsPanel>

      <ChipConfirmModal
        open={pendingRemoval !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRemoval(null)
        }}
        title='Remove teammate'
        text={[
          { text: pendingRemoval?.name ?? 'This teammate', bold: true },
          ' loses access to this workspace',
        ]}
        confirm={{
          label: 'Remove',
          pendingLabel: 'Removing…',
          onClick: () =>
            pendingRemoval && removeMember.mutateAsync({ userId: pendingRemoval.id, workspaceId }),
        }}
      />
      {invitationActions.dialog}

      {canManage && (
        <InviteModal
          open={isInviteModalOpen}
          onOpenChange={setIsInviteModalOpen}
          workspaceId={workspaceId}
          workspaceName={activeWorkspace?.name ?? 'Workspace'}
          inviteDisabledReason={inviteDisabledReason}
          organizationId={activeWorkspace?.organizationId ?? null}
          canInvite={canManage}
        />
      )}
    </>
  )
}
