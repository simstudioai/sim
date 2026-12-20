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
import type { RosterMember, RosterWorkspaceAccess } from '@/lib/api/contracts/organization'
import { useUpdateWorkspacePermissions } from '@/hooks/queries/invitations'
import { useUpdateOrganizationMemberRole } from '@/hooks/queries/organization'

const logger = createLogger('RoleControls')

export const ORG_ROLE_OPTIONS = [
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
