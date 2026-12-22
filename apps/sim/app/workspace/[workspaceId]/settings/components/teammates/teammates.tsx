'use client'

import { useCallback, useMemo, useState } from 'react'
import { ActivityRow, Avatar, Chip, ChipConfirmModal, ChipDropdown, Plus, toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { formatDate } from '@sim/utils/formatting'
import { useQueryClient } from '@tanstack/react-query'
import { useParams, useRouter } from 'next/navigation'
import {
  RoleLockTooltip,
  workspaceMemberRemovalLockReason,
  workspaceRoleLockReason,
  type WorkspaceRoleSource,
} from '@/components/permissions'
import { canMutateWorkspaceSettingsSection } from '@/components/settings/navigation'
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
import type { WorkspacePermission } from '@/lib/api/contracts/workspaces'
import { buildUpgradeHref } from '@/lib/billing/upgrade-reasons'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { InviteModal } from '@/app/workspace/[workspaceId]/components/invite-modal'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { CurrentWorkspaceBudget } from '@/app/workspace/[workspaceId]/settings/components/teammates/components/current-workspace-budget/current-workspace-budget'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import {
  useCancelWorkspaceInvitation,
  usePendingInvitations,
  useRemoveWorkspaceMember,
  useResendWorkspaceInvitation,
  useUpdateWorkspacePermissions,
} from '@/hooks/queries/invitations'
import { prefetchUpgradeBillingData } from '@/hooks/queries/subscription'
import {
  prefetchWorkspaceSettings,
  useWorkspacePermissionsQuery,
  useWorkspacesQuery,
} from '@/hooks/queries/workspace'
import { useWorkspaceInvitePolicy } from '@/hooks/use-workspace-invite-policy'

const ROLE_OPTIONS = [
  { value: 'read', label: 'Read' },
  { value: 'write', label: 'Write' },
  { value: 'admin', label: 'Admin' },
] as const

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

function copyToClipboard(text: string) {
  void navigator.clipboard.writeText(text)
}

function buildInviteLink(invitationId: string, token: string) {
  return `${window.location.origin}/invite/${invitationId}?token=${token}`
}

export function Teammates() {
  const params = useParams()
  const workspaceId = (params?.workspaceId as string) || ''

  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const { billingEnabled } = useDeploymentShape()
  const [isInviteModalOpen, setIsInviteModalOpen] = useState(false)

  const { data: permissions, isPending: permissionsLoading } =
    useWorkspacePermissionsQuery(workspaceId)
  const { data: invitations } = usePendingInvitations(workspaceId)
  const { data: workspaces } = useWorkspacesQuery()

  const router = useRouter()
  const queryClient = useQueryClient()
  const { inviteDisabledReason, isInvitationsDisabled } = useWorkspaceInvitePolicy(workspaceId)

  const resendInvitation = useResendWorkspaceInvitation()
  const cancelInvitation = useCancelWorkspaceInvitation()
  const removeMember = useRemoveWorkspaceMember()
  const [pendingRemoval, setPendingRemoval] = useState<{
    kind: 'member' | 'invite'
    id: string
    email: string
  } | null>(null)
  const updatePermissions = useUpdateWorkspacePermissions()

  const viewer = permissions?.viewer
  const canManage = canMutateWorkspaceSettingsSection('teammates', {
    canEdit: viewer?.permissionType === 'write' || viewer?.permissionType === 'admin',
    canAdmin: Boolean(viewer?.isAdmin),
  })

  const activeWorkspace = workspaces?.find((workspace) => workspace.id === workspaceId)

  const upgradeHref = buildUpgradeHref(workspaceId, 'seats')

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
    if (isInvitationsDisabled) {
      if (billingEnabled) router.push(upgradeHref)
      return
    }
    setIsInviteModalOpen(true)
  }

  const teammates = useMemo<Teammate[]>(() => {
    const members: Teammate[] = (permissions?.users ?? []).map((member) => ({
      key: member.userId,
      email: member.email,
      name: member.name ?? member.email,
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
          placeholder: 'Search teammates...',
        }}
        actions={
          canManage
            ? [
                {
                  text: 'Invite',
                  icon: Plus,
                  variant: 'primary',
                  onSelect: handleInvite,
                  tooltip: inviteDisabledReason ?? undefined,
                  onPrefetch: isInvitationsDisabled ? prefetchUpgrade : undefined,
                },
              ]
            : []
        }
      >
        <CurrentWorkspaceBudget workspaceId={workspaceId} />
        {permissionsLoading ? null : showNoResults && searchTerm.trim() ? (
          <SettingsEmptyState variant='inline'>
            {`No teammates found matching “${searchTerm}”`}
          </SettingsEmptyState>
        ) : (
          <SettingsList title={`Teammates (${teammates.length})`} empty='No teammates yet'>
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

              return (
                <ActivityRow
                  key={teammate.key}
                  readOnly
                  density='comfortable'
                  leading={
                    <Avatar size='xs' name={teammate.name} src={teammate.image} aria-hidden />
                  }
                  title={teammate.name}
                  detail={teammate.name === teammate.email ? undefined : teammate.email}
                  textMetadata={
                    <>
                      <span className='whitespace-nowrap'>{teammate.status}</span>
                      <RoleLockTooltip reason={lockReason}>
                        <ChipDropdown
                          value={teammate.role}
                          onChange={(role) =>
                            handleRoleChange(teammate, role as WorkspacePermission)
                          }
                          options={ROLE_OPTIONS}
                          matchTriggerWidth={false}
                          disabled={
                            teammate.isPending ||
                            !canManage ||
                            teammate.userId === viewer?.userId ||
                            lockReason !== null
                          }
                        />
                      </RoleLockTooltip>
                    </>
                  }
                  actions={
                    teammate.isPending ? (
                      <RowActionsMenu
                        label='Invite actions'
                        actions={[
                          {
                            label: 'Copy email',
                            onSelect: () => copyToClipboard(teammate.email),
                          },
                          ...(canManage
                            ? [
                                {
                                  label: 'Resend invite',
                                  disabled: resendInvitation.isPending,
                                  onSelect: () => {
                                    if (teammate.invitationId) {
                                      resendInvitation.mutate(
                                        { invitationId: teammate.invitationId, workspaceId },
                                        {
                                          onError: (error) => {
                                            toast.error("Couldn't resend invite", {
                                              description: getErrorMessage(
                                                error,
                                                'Please try again in a moment.'
                                              ),
                                            })
                                          },
                                        }
                                      )
                                    }
                                  },
                                },
                                {
                                  label: 'Copy invite link',
                                  onSelect: () => {
                                    if (teammate.invitationId && teammate.token) {
                                      copyToClipboard(
                                        buildInviteLink(teammate.invitationId, teammate.token)
                                      )
                                    }
                                  },
                                },
                                {
                                  label: 'Revoke invite',
                                  destructive: true,
                                  onSelect: () => {
                                    if (teammate.invitationId) {
                                      setPendingRemoval({
                                        kind: 'invite',
                                        id: teammate.invitationId,
                                        email: teammate.email,
                                      })
                                    }
                                  },
                                },
                              ]
                            : []),
                        ]}
                      />
                    ) : (
                      <>
                        {canManage && teammate.userId !== viewer?.userId && (
                          <RoleLockTooltip reason={removalLockReason}>
                            <Chip
                              className={DESTRUCTIVE_HOVER_CLASS}
                              disabled={removalLockReason !== null}
                              aria-label={`Remove ${teammate.email}`}
                              onClick={() => {
                                if (teammate.userId) {
                                  setPendingRemoval({
                                    kind: 'member',
                                    id: teammate.userId,
                                    email: teammate.email,
                                  })
                                }
                              }}
                            >
                              Remove
                            </Chip>
                          </RoleLockTooltip>
                        )}
                        <Chip
                          aria-label={`Copy email of ${teammate.email}`}
                          onClick={() => copyToClipboard(teammate.email)}
                        >
                          Copy email
                        </Chip>
                      </>
                    )
                  }
                />
              )
            })}
          </SettingsList>
        )}
      </SettingsPanel>

      <ChipConfirmModal
        open={pendingRemoval !== null}
        onOpenChange={(open) => {
          if (!open && !removeMember.isPending && !cancelInvitation.isPending) {
            setPendingRemoval(null)
          }
        }}
        srTitle={pendingRemoval?.kind === 'invite' ? 'Revoke invite' : 'Remove teammate'}
        title={pendingRemoval?.kind === 'invite' ? 'Revoke invite' : 'Remove teammate'}
        text={
          pendingRemoval?.kind === 'invite'
            ? [
                'Revoke the invite for ',
                { text: pendingRemoval.email, bold: true },
                '? The link in their email stops working.',
              ]
            : [
                'Remove ',
                { text: pendingRemoval?.email ?? 'this teammate', bold: true },
                ' from this workspace? They lose access to it.',
              ]
        }
        confirm={{
          label: pendingRemoval?.kind === 'invite' ? 'Revoke' : 'Remove',
          pending: removeMember.isPending || cancelInvitation.isPending,
          pendingLabel: pendingRemoval?.kind === 'invite' ? 'Revoking...' : 'Removing...',
          onClick: () => {
            if (!pendingRemoval) return
            if (pendingRemoval.kind === 'invite') {
              cancelInvitation.mutate(
                { invitationId: pendingRemoval.id, workspaceId },
                {
                  onSuccess: () => setPendingRemoval(null),
                  onError: (error) => {
                    toast.error("Couldn't revoke invite", {
                      description: getErrorMessage(error, 'Please try again in a moment.'),
                    })
                  },
                }
              )
              return
            }
            removeMember.mutate(
              { userId: pendingRemoval.id, workspaceId },
              {
                onSuccess: () => setPendingRemoval(null),
                onError: (error) => {
                  toast.error("Couldn't remove teammate", {
                    description: getErrorMessage(error, 'Please try again in a moment.'),
                  })
                },
              }
            )
          },
        }}
      />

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
