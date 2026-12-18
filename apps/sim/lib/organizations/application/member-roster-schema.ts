import { z } from 'zod'
import { organizationRoleSchema } from '@/lib/api/contracts/primitives'

export const rosterWorkspaceAccessSchema = z.object({
  workspaceId: z.string(),
  workspaceName: z.string(),
  permission: z.enum(['admin', 'write', 'read']),
  /**
   * Why this role is fixed, when it is. Carried so the roster can disable the
   * controls the workspace-permissions route refuses, the way the teammates list
   * already does — without them it offers an edit that can only fail.
   */
  roleSource: z.enum(['owner', 'explicit', 'org-admin']),
  isBilledAccount: z.boolean(),
})

export const rosterMemberSchema = z.object({
  memberId: z.string(),
  userId: z.string(),
  role: z.enum(['owner', 'admin', 'member', 'external']),
  createdAt: z.string(),
  name: z.string(),
  email: z.string(),
  image: z.string().nullable(),
  /** Set while a directory deactivation blocks the member's sign-in; access is otherwise intact. */
  suspendedAt: z.string().nullable(),
  /** The organization's directory owns this role, so a manual change to it is refused. */
  isRoleDirectoryManaged: z.boolean().optional(),
  /**
   * An organization owner or admin: admin on every team workspace by role. Those workspaces are
   * not repeated in `workspaces`; read the full list with `rosterMemberWorkspaceAccess`. Absent
   * from rosters served before the flag, which listed every workspace in `workspaces`.
   */
  isTeamWorkspaceAdmin: z.boolean().optional(),
  workspaces: z.array(rosterWorkspaceAccessSchema),
})

export const rosterPendingInvitationSchema = z.object({
  id: z.string(),
  email: z.string(),
  role: z.string(),
  kind: z.enum(['organization', 'workspace']),
  membershipIntent: z.enum(['internal', 'external']).optional(),
  createdAt: z.string(),
  expiresAt: z.string(),
  inviteeName: z.string().nullable(),
  inviteeImage: z.string().nullable(),
  workspaces: z.array(rosterWorkspaceAccessSchema),
})

export const organizationRosterSchema = z.object({
  members: z.array(rosterMemberSchema),
  pendingInvitations: z.array(rosterPendingInvitationSchema),
  workspaces: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      /** Set on team workspaces, the ones every `isTeamWorkspaceAdmin` member administers. */
      team: z.object({ ownerId: z.string(), billedAccountUserId: z.string() }).optional(),
    })
  ),
  /**
   * The caller's own standing, which a paged roster may not list on the page they read.
   * `isRoleDirectoryManaged` is read for owners and admins only, like the members' own.
   */
  viewer: z
    .object({
      role: organizationRoleSchema,
      isRoleDirectoryManaged: z.boolean().optional(),
    })
    .optional(),
  /** Every person a paged roster lists for its search, across pages; sent with the first page only. */
  memberTotal: z.number().int().min(0).optional(),
})

export type OrganizationRoster = z.infer<typeof organizationRosterSchema>
export type RosterWorkspaceAccess = z.infer<typeof rosterWorkspaceAccessSchema>
export type RosterMember = z.infer<typeof rosterMemberSchema>

/**
 * A member's access to every workspace in the roster: their own `workspaces`, plus, for an
 * organization admin, admin on each team workspace by role (as the workspace owner where they
 * own it, so the controls the permissions route refuses stay locked).
 */
export function rosterMemberWorkspaceAccess(
  member: RosterMember,
  rosterWorkspaces: OrganizationRoster['workspaces']
): RosterWorkspaceAccess[] {
  if (!member.isTeamWorkspaceAdmin) return member.workspaces
  const teamAccess: RosterWorkspaceAccess[] = []
  for (const workspace of rosterWorkspaces) {
    if (!workspace.team) continue
    teamAccess.push({
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      permission: 'admin',
      roleSource: workspace.team.ownerId === member.userId ? 'owner' : 'org-admin',
      isBilledAccount: workspace.team.billedAccountUserId === member.userId,
    })
  }
  teamAccess.push(...member.workspaces)
  return teamAccess
}
