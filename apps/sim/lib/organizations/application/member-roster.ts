import { db } from '@sim/db'
import {
  invitation,
  invitationWorkspaceGrant,
  member,
  permissions,
  user,
  workspace,
} from '@sim/db/schema'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { authorizeOrganizationOperation } from '@/lib/core/application/organization-authorization'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { expireStalePendingInvitationsForOrganization } from '@/lib/invitations/core'
import type {
  OrganizationRoster,
  RosterMember,
  RosterWorkspaceAccess,
} from '@/lib/organizations/application/member-roster-schema'
import {
  capabilityRefusal,
  isOrganizationCapabilityWithheld,
} from '@/lib/permission-groups/capability-assertions'
import { listDirectoryManagedMemberIds } from '@/ee/scim/lib/managed-membership'

/** permission-group-exempt: members are checked below; admins retain access to manage the directory setting. */
export const readOrganizationRosterOperation = defineOrganizationOperation({
  id: 'organization.members.roster',
  contentDelivery: 'none',
  minimumRole: 'member',
  capability: 'none',
  principalKinds: ['session', 'organization_delegated'],
  delegationAudience: 'sim:settings',
  delegatedServices: ['copilot'],
})

export const readOrganizationRoster: OperationUseCase<
  typeof readOrganizationRosterOperation,
  { organizationId: string },
  OrganizationRoster
> = {
  operation: readOrganizationRosterOperation,
  async execute({ principal, input }) {
    const callerMembership = await authorizeOrganizationOperation(
      principal,
      readOrganizationRosterOperation,
      input
    )
    const { organizationId } = callerMembership
    if (
      !isOrgAdminRole(callerMembership.role) &&
      (await isOrganizationCapabilityWithheld(organizationId, 'organization.member_directory'))
    )
      throw new OrchestrationError('forbidden', capabilityRefusal('organization.member_directory'))
    const memberRows = await db
      .select({
        memberId: member.id,
        userId: member.userId,
        role: member.role,
        createdAt: member.createdAt,
        userName: user.name,
        userEmail: user.email,
        userImage: user.image,
        userSuspendedAt: user.suspendedAt,
      })
      .from(member)
      .innerJoin(user, eq(member.userId, user.id))
      .where(eq(member.organizationId, organizationId))

    const members: RosterMember[] = memberRows.map((row) => ({
      memberId: row.memberId,
      userId: row.userId,
      role: row.role === 'owner' ? 'owner' : row.role === 'admin' ? 'admin' : 'member',
      createdAt: row.createdAt.toISOString(),
      name: row.userName,
      email: row.userEmail,
      image: row.userImage,
      suspendedAt: row.userSuspendedAt?.toISOString() ?? null,
      workspaces: [] as RosterWorkspaceAccess[],
    }))

    if (!isOrgAdminRole(callerMembership.role)) {
      const data = {
        members,
        pendingInvitations: [],
        workspaces: [],
      } satisfies OrganizationRoster
      return data
    }

    await expireStalePendingInvitationsForOrganization(organizationId)

    /**
     * Team workspaces: what an admin reaches through their role, and a section each. Member
     * workspaces, retired ones included, get neither, so the roster does not grow an admin entry
     * and a section per member; one gets a section only once it is shared (see `sharedWorkspaces`).
     */
    const orgWorkspaces = await db
      .select({
        id: workspace.id,
        name: workspace.name,
        ownerId: workspace.ownerId,
        billedAccountUserId: workspace.billedAccountUserId,
      })
      .from(workspace)
      .where(
        and(
          eq(workspace.organizationId, organizationId),
          isNull(workspace.archivedAt),
          isNull(workspace.memberUserId),
          isNull(workspace.retiredAt)
        )
      )

    const teamWorkspaceIds = new Set(orgWorkspaces.map((ws) => ws.id))
    const liveOrganizationWorkspace = and(
      eq(workspace.id, permissions.entityId),
      eq(workspace.organizationId, organizationId),
      isNull(workspace.archivedAt)
    )

    /** Explicit grants on every live workspace of the organization, member workspaces included. */
    const memberPermissions = await db
      .select({
        userId: permissions.userId,
        workspaceId: permissions.entityId,
        permission: permissions.permissionType,
        workspaceName: workspace.name,
        workspaceMemberUserId: workspace.memberUserId,
        ownerId: workspace.ownerId,
        billedAccountUserId: workspace.billedAccountUserId,
      })
      .from(permissions)
      .innerJoin(workspace, liveOrganizationWorkspace)
      .innerJoin(
        member,
        and(eq(member.userId, permissions.userId), eq(member.organizationId, organizationId))
      )
      .where(eq(permissions.entityType, 'workspace'))

    const permissionsByUser = new Map<string, RosterWorkspaceAccess[]>()
    for (const row of memberPermissions) {
      const list = permissionsByUser.get(row.userId) ?? []
      list.push({
        workspaceId: row.workspaceId,
        workspaceName: row.workspaceName,
        permission: row.permission,
        roleSource: row.ownerId === row.userId ? 'owner' : 'explicit',
        isBilledAccount: row.billedAccountUserId === row.userId,
      })
      permissionsByUser.set(row.userId, list)
    }

    const directoryManagedIds = await listDirectoryManagedMemberIds(organizationId)

    const membersWithWorkspaceAccess = members.map((rosterMember) => {
      const isOrgAdmin = isOrgAdminRole(rosterMember.role)
      return {
        ...rosterMember,
        isRoleDirectoryManaged: directoryManagedIds.has(rosterMember.userId),
        workspaces: isOrgAdmin
          ? [
              ...orgWorkspaces.map((ws) => ({
                workspaceId: ws.id,
                workspaceName: ws.name,
                permission: 'admin' as const,
                /**
                 * Owner wins over the derived organization grant, matching
                 * `getUsersWithPermissions` — otherwise the same person reads as
                 * `owner` in the teammates list and `org-admin` here.
                 */
                roleSource:
                  ws.ownerId === rosterMember.userId ? ('owner' as const) : ('org-admin' as const),
                isBilledAccount: ws.billedAccountUserId === rosterMember.userId,
              })),
              /** Their own member workspace, and any other they were granted outright. */
              ...(permissionsByUser.get(rosterMember.userId) ?? []).filter(
                (access) => !teamWorkspaceIds.has(access.workspaceId)
              ),
            ]
          : (permissionsByUser.get(rosterMember.userId) ?? []),
      }
    })

    const externalPermissionRows = await db
      .select({
        userId: user.id,
        userName: user.name,
        userEmail: user.email,
        userImage: user.image,
        userSuspendedAt: user.suspendedAt,
        workspaceId: permissions.entityId,
        permission: permissions.permissionType,
        createdAt: permissions.createdAt,
        workspaceName: workspace.name,
        workspaceMemberUserId: workspace.memberUserId,
        ownerId: workspace.ownerId,
        billedAccountUserId: workspace.billedAccountUserId,
      })
      .from(permissions)
      .innerJoin(workspace, liveOrganizationWorkspace)
      .innerJoin(user, eq(permissions.userId, user.id))
      .leftJoin(member, and(eq(member.userId, user.id), eq(member.organizationId, organizationId)))
      .where(and(eq(permissions.entityType, 'workspace'), isNull(member.id)))

    const externalMembersByUser = new Map<
      string,
      {
        memberId: string
        userId: string
        role: 'external'
        createdAt: Date
        name: string
        email: string
        image: string | null
        suspendedAt: string | null
        workspaces: RosterWorkspaceAccess[]
      }
    >()

    for (const row of externalPermissionRows) {
      const existing = externalMembersByUser.get(row.userId)
      const workspaceAccess: RosterWorkspaceAccess = {
        workspaceId: row.workspaceId,
        workspaceName: row.workspaceName,
        permission: row.permission,
        roleSource: row.ownerId === row.userId ? 'owner' : 'explicit',
        isBilledAccount: row.billedAccountUserId === row.userId,
      }

      if (existing) {
        existing.workspaces.push(workspaceAccess)
        if (row.createdAt < existing.createdAt) existing.createdAt = row.createdAt
        continue
      }

      externalMembersByUser.set(row.userId, {
        memberId: `external-${row.userId}`,
        userId: row.userId,
        role: 'external',
        createdAt: row.createdAt,
        name: row.userName,
        email: row.userEmail,
        image: row.userImage,
        suspendedAt: row.userSuspendedAt?.toISOString() ?? null,
        workspaces: [workspaceAccess],
      })
    }

    const externalMembers = [...externalMembersByUser.values()].map((rosterMember) => ({
      ...rosterMember,
      createdAt: rosterMember.createdAt.toISOString(),
    }))
    const rosterMembers = [...membersWithWorkspaceAccess, ...externalMembers]

    const pendingInvitationRows = await db
      .select({
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
        kind: invitation.kind,
        membershipIntent: invitation.membershipIntent,
        createdAt: invitation.createdAt,
        expiresAt: invitation.expiresAt,
        inviteeName: user.name,
        inviteeImage: user.image,
      })
      .from(invitation)
      .leftJoin(user, sql`lower(${user.email}) = lower(${invitation.email})`)
      .where(and(eq(invitation.organizationId, organizationId), eq(invitation.status, 'pending')))

    const pendingInvitationIds = pendingInvitationRows.map((row) => row.id)
    const pendingGrants =
      pendingInvitationIds.length > 0
        ? await db
            .select({
              invitationId: invitationWorkspaceGrant.invitationId,
              workspaceId: invitationWorkspaceGrant.workspaceId,
              permission: invitationWorkspaceGrant.permission,
              workspaceName: workspace.name,
              liveWorkspaceId: workspace.id,
            })
            .from(invitationWorkspaceGrant)
            .leftJoin(
              workspace,
              and(
                eq(workspace.id, invitationWorkspaceGrant.workspaceId),
                eq(workspace.organizationId, organizationId),
                isNull(workspace.archivedAt)
              )
            )
            .where(inArray(invitationWorkspaceGrant.invitationId, pendingInvitationIds))
        : []

    const grantsByInvitation = new Map<string, RosterWorkspaceAccess[]>()
    for (const row of pendingGrants) {
      const list = grantsByInvitation.get(row.invitationId) ?? []
      list.push({
        workspaceId: row.workspaceId,
        workspaceName: row.workspaceName ?? 'Workspace',
        permission: row.permission,
        /** A pending invitee holds no row yet, so nothing is inherited. */
        roleSource: 'explicit',
        isBilledAccount: false,
      })
      grantsByInvitation.set(row.invitationId, list)
    }

    /**
     * Member workspaces shared with someone other than their member, or offered by a pending
     * invitation, get a section, so an admin can see and manage those grants.
     */
    const sharedWorkspaces = new Map<string, string>()
    for (const row of [...memberPermissions, ...externalPermissionRows]) {
      if (!teamWorkspaceIds.has(row.workspaceId) && row.userId !== row.workspaceMemberUserId)
        sharedWorkspaces.set(row.workspaceId, row.workspaceName)
    }
    for (const row of pendingGrants) {
      if (row.liveWorkspaceId && row.workspaceName && !teamWorkspaceIds.has(row.liveWorkspaceId))
        sharedWorkspaces.set(row.liveWorkspaceId, row.workspaceName)
    }

    const pendingInvitations = pendingInvitationRows.map((row) => ({
      id: row.id,
      email: row.email,
      role: row.membershipIntent === 'external' ? 'external' : row.role,
      kind: row.kind,
      membershipIntent: row.membershipIntent,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      inviteeName: row.inviteeName,
      inviteeImage: row.inviteeImage,
      workspaces: grantsByInvitation.get(row.id) ?? [],
    }))

    const data = {
      members: rosterMembers,
      pendingInvitations,
      workspaces: [
        ...orgWorkspaces.map((ws) => ({ id: ws.id, name: ws.name })),
        ...[...sharedWorkspaces].map(([id, name]) => ({ id, name })),
      ],
    } satisfies OrganizationRoster
    return data
  },
}
