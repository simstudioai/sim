'use client'

import { useState } from 'react'
import { ChipConfirmModal, ChipDropdown, ChipTag, toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { isOrgAdminRole, isSearchOnlySeat } from '@sim/platform-authz/predicates'
import { getErrorMessage } from '@sim/utils/errors'
import {
  organizationRoleLockReason,
  type OrgRole,
  type PermissionType,
  RoleLockTooltip,
  SEAT_CLASS_LABELS,
  SEAT_CLASS_OPTIONS,
  workspaceRoleLockReason,
} from '@/components/permissions'
import type {
  RosterMember,
  RosterPendingInvitation,
  RosterWorkspaceAccess,
} from '@/lib/api/contracts/organization'
import type { RowAction } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import {
  useCancelWorkspaceInvitation,
  useResendWorkspaceInvitation,
  useUpdateWorkspacePermissions,
} from '@/hooks/queries/invitations'
import {
  useCancelInvitation,
  useResendInvitation,
  useUpdateInvitation,
  useUpdateOrganizationMember,
} from '@/hooks/queries/organization'

const logger = createLogger('RoleControls')

const ORG_ROLE_OPTIONS = [
  { value: 'admin', label: 'Admin' },
  { value: 'member', label: 'Member' },
] as const

export const WORKSPACE_ROLE_OPTIONS = [
  { value: 'read', label: 'Read' },
  { value: 'write', label: 'Write' },
  { value: 'admin', label: 'Admin' },
] as const

const ORG_ROLE_LABELS: Record<RosterMember['role'], string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
  external: 'External',
}

interface OrganizationRoleControlProps {
  organizationId: string
  member: Pick<RosterMember, 'userId' | 'role' | 'seatClass' | 'isRoleDirectoryManaged'>
  canManage: boolean
  isSelf: boolean
}

/**
 * A person's organization role: a dropdown an admin can change, or a tag for the owner, an outside
 * collaborator, the viewer themselves, and anyone the viewer cannot manage.
 */
export function OrganizationRoleControl({
  organizationId,
  member,
  canManage,
  isSelf,
}: OrganizationRoleControlProps) {
  const updateMember = useUpdateOrganizationMember()
  if (!canManage || isSelf || member.role === 'owner' || member.role === 'external')
    return <ChipTag variant='mono'>{ORG_ROLE_LABELS[member.role]}</ChipTag>

  const lockReason =
    organizationRoleLockReason(member.isRoleDirectoryManaged) ??
    (isSearchOnlySeat(member.seatClass) ? 'Admins need Platform access' : null)
  return (
    <RoleLockTooltip reason={lockReason}>
      <ChipDropdown
        value={member.role}
        onChange={(role) =>
          updateMember
            .mutateAsync({ orgId: organizationId, userId: member.userId, role: role as OrgRole })
            .catch((error) => logger.error('Failed to update member role', { error }))
        }
        options={ORG_ROLE_OPTIONS}
        matchTriggerWidth={false}
        aria-label='Organization role'
        disabled={updateMember.isPending || lockReason !== null}
      />
    </RoleLockTooltip>
  )
}

interface SeatClassControlProps {
  organizationId: string
  member: Pick<RosterMember, 'userId' | 'name' | 'email' | 'role' | 'seatClass'>
  canManage: boolean
}

/**
 * Whether a member has the whole platform or is Search-only: a dropdown an admin can change, or a
 * tag for everyone else. Making someone Search-only ends their workspace access, so it asks first.
 */
export function SeatClassControl({ organizationId, member, canManage }: SeatClassControlProps) {
  const updateMember = useUpdateOrganizationMember()
  const [isConfirming, setIsConfirming] = useState(false)
  const seatClass = member.seatClass ?? 'platform'
  if (!canManage) return <ChipTag variant='mono'>{SEAT_CLASS_LABELS[seatClass]}</ChipTag>

  const isAdmin = isOrgAdminRole(member.role)
  const changeTo = (next: keyof typeof SEAT_CLASS_LABELS) =>
    updateMember.mutate(
      { orgId: organizationId, userId: member.userId, seatClass: next },
      { onSuccess: () => setIsConfirming(false) }
    )
  return (
    <>
      <RoleLockTooltip reason={isAdmin ? 'Admins need Platform access' : null}>
        <ChipDropdown
          value={seatClass}
          onChange={(next) => {
            if (next === seatClass) return
            if (next === 'search') setIsConfirming(true)
            else changeTo('platform')
          }}
          options={SEAT_CLASS_OPTIONS}
          matchTriggerWidth={false}
          aria-label='Access'
          disabled={updateMember.isPending || isAdmin}
        />
      </RoleLockTooltip>
      <ChipConfirmModal
        open={isConfirming}
        onOpenChange={(open) => {
          if (!updateMember.isPending) setIsConfirming(open)
        }}
        title='Make Search-only'
        text={[
          { text: member.name || member.email, bold: true },
          ' will lose access to every workspace and to Meetings, and their seat is freed. Shared work they own goes to the organization owner. Their member workspace is kept and comes back with Platform access.',
        ]}
        confirm={{
          label: 'Make Search-only',
          pendingLabel: 'Saving...',
          pending: updateMember.isPending,
          disabled: updateMember.isPending,
          onClick: () => changeTo('search'),
        }}
      />
    </>
  )
}

interface WorkspaceRoleControlProps {
  organizationId: string
  userId: string
  access: RosterWorkspaceAccess
  canManage: boolean
  isSelf: boolean
}

/**
 * A person's role in one workspace. Every lock reason has a matching server guard, so a locked
 * control is one the permissions route would have refused; an admin never demotes themselves.
 */
export function WorkspaceRoleControl({
  organizationId,
  userId,
  access,
  canManage,
  isSelf,
}: WorkspaceRoleControlProps) {
  const updatePermissions = useUpdateWorkspacePermissions()
  const lockReason = access.isRetired
    ? 'Retired workspaces are read-only'
    : workspaceRoleLockReason(access.roleSource, { isBilledAccount: access.isBilledAccount })
  const wouldDemoteSelf = isSelf && access.permission === 'admin'

  return (
    <RoleLockTooltip reason={lockReason}>
      <ChipDropdown
        value={access.permission}
        onChange={(permission) =>
          updatePermissions
            .mutateAsync({
              workspaceId: access.workspaceId,
              organizationId,
              updates: [{ userId, permissions: permission as PermissionType }],
            })
            .catch((error) => logger.error('Failed to update workspace permission', { error }))
        }
        options={WORKSPACE_ROLE_OPTIONS}
        matchTriggerWidth={false}
        aria-label={`Role in ${access.workspaceName}`}
        disabled={
          !canManage || lockReason !== null || wouldDemoteSelf || updatePermissions.isPending
        }
      />
    </RoleLockTooltip>
  )
}

interface InvitationRoleControlProps {
  organizationId: string
  invitation: Pick<
    RosterPendingInvitation,
    'id' | 'kind' | 'role' | 'seatClass' | 'membershipIntent'
  >
  canManage: boolean
}

/**
 * The organization role an invitation offers: a dropdown an admin can change, or a tag for an
 * outside collaborator, a workspace-only invitation, and anyone the viewer cannot manage.
 */
export function InvitationRoleControl({
  organizationId,
  invitation,
  canManage,
}: InvitationRoleControlProps) {
  const updateInvitation = useUpdateInvitation()
  const isExternal = invitation.membershipIntent === 'external'
  const role = invitation.role === 'admin' ? 'admin' : 'member'
  if (
    isExternal ||
    invitation.kind === 'workspace' ||
    isSearchOnlySeat(invitation.seatClass) ||
    !canManage
  )
    return <ChipTag variant='mono'>{isExternal ? 'External' : ORG_ROLE_LABELS[role]}</ChipTag>

  return (
    <ChipDropdown
      value={role}
      onChange={(next) =>
        updateInvitation
          .mutateAsync({
            orgId: organizationId,
            invitationId: invitation.id,
            role: next as OrgRole,
          })
          .catch((error) => logger.error('Failed to update invitation role', { error }))
      }
      options={ORG_ROLE_OPTIONS}
      matchTriggerWidth={false}
      aria-label='Invited role'
      disabled={updateInvitation.isPending}
    />
  )
}

interface InvitationGrantControlProps {
  organizationId: string
  invitationId: string
  grant: Pick<RosterWorkspaceAccess, 'workspaceId' | 'permission'>
  canManage: boolean
}

/** The role an invitation offers in one workspace, which an admin can change before it is accepted. */
export function InvitationGrantControl({
  organizationId,
  invitationId,
  grant,
  canManage,
}: InvitationGrantControlProps) {
  const updateInvitation = useUpdateInvitation()
  return (
    <ChipDropdown
      value={grant.permission}
      onChange={(permission) =>
        updateInvitation
          .mutateAsync({
            orgId: organizationId,
            invitationId,
            grants: [{ workspaceId: grant.workspaceId, permission: permission as PermissionType }],
          })
          .catch((error) => logger.error('Failed to update invitation grant', { error }))
      }
      options={WORKSPACE_ROLE_OPTIONS}
      matchTriggerWidth={false}
      aria-label='Invited role'
      disabled={!canManage || updateInvitation.isPending}
    />
  )
}

interface PendingInvitationRemoval {
  invitationId: string
  email: string
  workspaceId?: string
}

/**
 * Resend and withdraw for one workspace's grant of an invitation, as row actions, plus the confirm
 * dialog Withdraw opens (render `dialog` once beside the list). Withdrawing removes only this
 * workspace, unlike revoking the whole invitation.
 */
export function useWorkspaceInvitationActions(organizationId: string) {
  const resendInvitation = useResendWorkspaceInvitation()
  const withdrawInvitation = useCancelWorkspaceInvitation()
  const [pending, setPending] = useState<PendingInvitationRemoval | null>(null)
  const actions = (invitationId: string, workspaceId: string, email: string): RowAction[] => [
    {
      label: 'Resend invite',
      disabled: resendInvitation.isPending,
      onSelect: () =>
        resendInvitation.mutateAsync({ invitationId, workspaceId }).catch((error) => {
          logger.error('Failed to resend invitation', { error })
          toast.error("Couldn't resend invite", {
            description: getErrorMessage(error, 'Please try again in a moment.'),
          })
        }),
    },
    {
      label: 'Withdraw invite',
      destructive: true,
      onSelect: () => setPending({ invitationId, workspaceId, email }),
    },
  ]
  const dialog = (
    <ChipConfirmModal
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open && !withdrawInvitation.isPending) setPending(null)
      }}
      srTitle='Withdraw invite'
      title='Withdraw invite'
      text={[
        'Withdraw the invite for ',
        { text: pending?.email ?? 'this person', bold: true },
        ' to this workspace? Their invitation to other workspaces stays.',
      ]}
      confirm={{
        label: 'Withdraw',
        pending: withdrawInvitation.isPending,
        pendingLabel: 'Withdrawing...',
        onClick: () => {
          if (!pending?.workspaceId) return
          withdrawInvitation
            .mutateAsync({
              invitationId: pending.invitationId,
              workspaceId: pending.workspaceId,
              organizationId,
            })
            .then(() => setPending(null))
            .catch((error) => {
              logger.error('Failed to withdraw invitation', { error })
              toast.error("Couldn't withdraw invite", {
                description: getErrorMessage(error, 'Please try again in a moment.'),
              })
            })
        },
      }}
    />
  )
  return { actions, dialog }
}

/**
 * Resend and revoke for an organization invitation, as row actions, plus the confirm dialog Revoke
 * opens (render `dialog` once beside the list).
 */
export function useOrganizationInvitationActions(organizationId: string) {
  const resendInvitation = useResendInvitation()
  const cancelInvitation = useCancelInvitation()
  const [pending, setPending] = useState<PendingInvitationRemoval | null>(null)
  const actions = (invitationId: string, email: string): RowAction[] => [
    {
      label: 'Resend invite',
      disabled: resendInvitation.isPending,
      onSelect: () =>
        resendInvitation
          .mutateAsync({ invitationId, orgId: organizationId })
          .catch((error) => logger.error('Failed to resend invitation', { error })),
    },
    {
      label: 'Revoke invite',
      destructive: true,
      onSelect: () => setPending({ invitationId, email }),
    },
  ]
  const dialog = (
    <ChipConfirmModal
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open && !cancelInvitation.isPending) setPending(null)
      }}
      srTitle='Revoke invite'
      title='Revoke invite'
      text={[
        'Revoke the invite for ',
        { text: pending?.email ?? 'this person', bold: true },
        '? The link in their email stops working.',
      ]}
      confirm={{
        label: 'Revoke',
        pending: cancelInvitation.isPending,
        pendingLabel: 'Revoking...',
        onClick: () => {
          if (!pending) return
          cancelInvitation
            .mutateAsync({ invitationId: pending.invitationId, orgId: organizationId })
            .then(() => setPending(null))
            .catch((error) => logger.error('Failed to revoke invitation', { error }))
        },
      }}
    />
  )
  return { actions, dialog }
}
