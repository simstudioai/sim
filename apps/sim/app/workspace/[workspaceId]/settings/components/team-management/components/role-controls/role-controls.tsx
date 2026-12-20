'use client'

import { ChipDropdown, ChipTag } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import {
  organizationRoleLockReason,
  type OrgRole,
  type PermissionType,
  RoleLockTooltip,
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
  useUpdateOrganizationMemberRole,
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
  member: Pick<RosterMember, 'userId' | 'role' | 'isRoleDirectoryManaged'>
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
  const updateMemberRole = useUpdateOrganizationMemberRole()
  if (!canManage || isSelf || member.role === 'owner' || member.role === 'external')
    return <ChipTag variant='mono'>{ORG_ROLE_LABELS[member.role]}</ChipTag>

  return (
    <RoleLockTooltip reason={organizationRoleLockReason(member.isRoleDirectoryManaged)}>
      <ChipDropdown
        value={member.role}
        onChange={(role) =>
          updateMemberRole
            .mutateAsync({ orgId: organizationId, userId: member.userId, role: role as OrgRole })
            .catch((error) => logger.error('Failed to update member role', { error }))
        }
        options={ORG_ROLE_OPTIONS}
        matchTriggerWidth={false}
        aria-label='Organization role'
        disabled={updateMemberRole.isPending || member.isRoleDirectoryManaged}
      />
    </RoleLockTooltip>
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
  invitation: Pick<RosterPendingInvitation, 'id' | 'kind' | 'role' | 'membershipIntent'>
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
  if (isExternal || invitation.kind === 'workspace' || !canManage)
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

/**
 * Resend and withdraw for one workspace's grant of an invitation, as row menu actions. Withdrawing
 * removes only this workspace, unlike revoking the whole invitation.
 */
export function useWorkspaceInvitationActions(organizationId: string) {
  const resendInvitation = useResendWorkspaceInvitation()
  const withdrawInvitation = useCancelWorkspaceInvitation()
  return (invitationId: string, workspaceId: string): RowAction[] => [
    {
      label: 'Resend invite',
      onSelect: () =>
        resendInvitation
          .mutateAsync({ invitationId, workspaceId })
          .catch((error) => logger.error('Failed to resend invitation', { error })),
    },
    {
      label: 'Withdraw invite',
      destructive: true,
      onSelect: () =>
        withdrawInvitation
          .mutateAsync({ invitationId, workspaceId, organizationId })
          .catch((error) => logger.error('Failed to withdraw invitation', { error })),
    },
  ]
}

/** Resend and revoke for an organization invitation, as row menu actions. */
export function useOrganizationInvitationActions(organizationId: string) {
  const resendInvitation = useResendInvitation()
  const cancelInvitation = useCancelInvitation()
  return (invitationId: string): RowAction[] => [
    {
      label: 'Resend invite',
      onSelect: () =>
        resendInvitation
          .mutateAsync({ invitationId, orgId: organizationId })
          .catch((error) => logger.error('Failed to resend invitation', { error })),
    },
    {
      label: 'Revoke invite',
      destructive: true,
      onSelect: () =>
        cancelInvitation
          .mutateAsync({ invitationId, orgId: organizationId })
          .catch((error) => logger.error('Failed to revoke invitation', { error })),
    },
  ]
}
