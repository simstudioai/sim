import { db } from '@sim/db'
import { member, type OrganizationKind, organization } from '@sim/db/schema'
import { and, eq, type SQL } from 'drizzle-orm'
import type { OrganizationRole } from '@/lib/api/contracts/primitives'
import type { DbOrTx } from '@/lib/db/types'

/**
 * Reads of a user's organization membership. A user holds at most one membership
 * (`member_user_id_unique`): a personal organization, of which they are the only member and owner,
 * or a team. Every answer is therefore one row or none.
 *
 * This module imports only the database, so auth, workspace, invitation and billing code can all
 * read membership without importing the membership mutations (and their import graph).
 */

/** The refusal when a user who already belongs to a team would join or start another. */
export const ALREADY_IN_ANOTHER_ORGANIZATION_MESSAGE =
  'User is already a member of another organization. Users can only belong to one organization at a time.'

export interface UserMembership {
  organizationId: string
  memberId: string
  role: OrganizationRole
  kind: OrganizationKind
}

/** A membership row whose role is none of the three every writer stores. */
export class UnknownOrganizationRoleError extends Error {
  constructor(role: string) {
    super(`Organization membership has an unknown role: ${role}`)
    this.name = 'UnknownOrganizationRoleError'
  }
}

/**
 * `member.role` is free text in the schema, and Better Auth's organization plugin can store a
 * comma-joined list. Every writer stores one of the three roles, so anything else is corrupt data
 * that must not be read as some role.
 */
export function toOrganizationRole(role: string): OrganizationRole {
  if (role === 'owner' || role === 'admin' || role === 'member') return role
  throw new UnknownOrganizationRoleError(role)
}

async function readMembership(
  userId: string,
  executor: DbOrTx,
  kind?: OrganizationKind
): Promise<UserMembership | null> {
  const conditions: SQL[] = [eq(member.userId, userId)]
  if (kind) conditions.push(eq(organization.kind, kind))
  const [row] = await executor
    .select({
      organizationId: member.organizationId,
      memberId: member.id,
      role: member.role,
      kind: organization.kind,
    })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(...conditions))
    .limit(1)
  return row ? { ...row, role: toOrganizationRole(row.role) } : null
}

/** The user's membership, personal or team, or null when they belong to no organization. */
export function getUserOrganization(
  userId: string,
  executor: DbOrTx = db
): Promise<UserMembership | null> {
  return readMembership(userId, executor)
}

/**
 * The organization the viewer belongs to, personal or team, or null when they belong to none. The
 * product lands there, and every workspace they can open renders in its shell: a workspace of
 * another organization (an external collaborator's, a guest's) or of none opens inside their own,
 * since an organization's surface is open only to its members.
 */
export async function getViewerOrganizationId(
  userId: string,
  executor: DbOrTx = db
): Promise<string | null> {
  return (await readMembership(userId, executor))?.organizationId ?? null
}

/**
 * The user's team membership, or null when they belong to none. A personal organization is no
 * obstacle to joining a team (the join retires it), so join, claim and externality decisions read
 * this rather than {@link getUserOrganization}.
 */
export function getUserTeamMembership(
  userId: string,
  executor: DbOrTx = db
): Promise<UserMembership | null> {
  return readMembership(userId, executor, 'team')
}

/** The user's personal organization membership, or null when they have none (or are in a team). */
export function getPersonalOrganizationMembership(
  userId: string,
  executor: DbOrTx = db
): Promise<UserMembership | null> {
  return readMembership(userId, executor, 'personal')
}

/**
 * The user's role in one organization, or null when they are not its member. `lock` holds the
 * membership row until commit, so a concurrent role change or removal waits.
 */
export async function getOrganizationMemberRole(
  organizationId: string,
  userId: string,
  executor: DbOrTx = db,
  lock?: 'update' | 'share'
): Promise<OrganizationRole | null> {
  const query = executor
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
  const [row] = lock ? await query.for(lock).limit(1) : await query.limit(1)
  return row ? toOrganizationRole(row.role) : null
}
