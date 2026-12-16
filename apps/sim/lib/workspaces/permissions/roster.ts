import { db } from '@sim/db'
import { invitation, invitationWorkspaceGrant, member, permissions, user } from '@sim/db/schema'
import { ORG_ADMIN_ROLES, type PermissionType } from '@sim/platform-authz/workspace'
import { or, type SQL, sql } from 'drizzle-orm'
import type { WorkspaceTeammate } from '@/lib/api/contracts/workspaces'
import {
  type CursorKey,
  type KeysetPage,
  keysetOrderBy,
  keysetPage,
  numberKey,
  resumeKeyset,
  searchFilter,
  textKey,
} from '@/lib/api/list-query'
import { payerOrganizationIdSql } from '@/lib/billing/core/payer-organization'
import type { WorkspaceWithOwner } from '@/lib/workspaces/permissions/utils'

const PAGE_SIZE = 50
/**
 * Names sort by their first characters only, so a page's cursor stays far below the contract's
 * 1,024-character bound whatever a person is called; the row key breaks the ties this leaves.
 */
const SORT_NAME_LENGTH = 64

type TeammateRow = {
  rank: number
  sortName: string
  key: string
  email: string
  name: string | null
  image: string | null
  permissionType: PermissionType
  isExternal: boolean
  isOrgAdmin: boolean
  /** Milliseconds since the epoch; a raw `timestamp` read would shift by the server's zone. */
  joinedMs: number | null
  token: string | null
} & ({ userId: string; invitationId: null } | { userId: null; invitationId: string })

/** Members before invitations, each by name (an invitation's is its address), then by row. */
const TEAMMATE_KEYS = [
  numberKey<TeammateRow>(sql`t.rank`, (row) => row.rank),
  textKey<TeammateRow>(sql`t.sort_name`, (row) => row.sortName),
  textKey<TeammateRow>(sql`t.key`, (row) => row.key),
]

/**
 * The workspace's roster as `getUsersWithPermissions` builds it: a permission row, or an admin
 * role in the workspace's team organization, which makes that person an admin here. Each person
 * appears once; the organization role wins the role and the external flag. Without
 * `includeInheritedAdmins`, only people with a permission row appear.
 */
function memberRows(ws: WorkspaceWithOwner, includeInheritedAdmins: boolean): SQL {
  return sql`
    explicit AS (
      SELECT ${user.id} AS user_id, ${user.email} AS email, ${user.name} AS name,
        ${user.image} AS image, ${permissions.permissionType}::text AS permission_type,
        ${permissions.createdAt} AS joined_at,
        ${payerOrganizationIdSql(member.organizationId)} AS team_organization_id
      FROM ${permissions}
      JOIN ${user} ON ${user.id} = ${permissions.userId}
      LEFT JOIN ${member} ON ${member.userId} = ${user.id}
      WHERE ${permissions.entityType} = 'workspace' AND ${permissions.entityId} = ${ws.id}
    ),
    admins AS (
      SELECT ${user.id} AS user_id, ${user.email} AS email, ${user.name} AS name,
        ${user.image} AS image, ${member.createdAt} AS joined_at
      FROM ${member}
      JOIN ${user} ON ${user.id} = ${member.userId}
      WHERE ${member.organizationId} = ${ws.teamOrganizationId}
        AND ${member.role} IN (${sql.join(
          ORG_ADMIN_ROLES.map((role) => sql`${role}`),
          sql`, `
        )})
    ),
    members AS (
      SELECT
        coalesce(e.user_id, a.user_id) AS user_id,
        coalesce(e.email, a.email) AS email,
        coalesce(e.name, a.name) AS name,
        coalesce(e.image, a.image) AS image,
        CASE WHEN a.user_id IS NULL THEN e.permission_type ELSE 'admin' END AS permission_type,
        a.user_id IS NULL AND e.user_id <> ${ws.ownerId}
          AND e.team_organization_id IS DISTINCT FROM ${ws.teamOrganizationId} AS is_external,
        a.user_id IS NOT NULL AS is_org_admin,
        coalesce(e.joined_at, a.joined_at) AS joined_at
      FROM explicit e FULL JOIN admins a ON a.user_id = e.user_id
      ${includeInheritedAdmins ? sql`` : sql`WHERE e.user_id IS NOT NULL`}
    )`
}

function invitationRows(ws: WorkspaceWithOwner): SQL {
  return sql`
    invites AS (
      SELECT ${invitation.id} AS invitation_id, ${invitation.email} AS email,
        ${invitation.token} AS token,
        ${invitationWorkspaceGrant.permission}::text AS permission_type,
        ${invitation.membershipIntent}::text = 'external' AS is_external
      FROM ${invitationWorkspaceGrant}
      JOIN ${invitation} ON ${invitation.id} = ${invitationWorkspaceGrant.invitationId}
      WHERE ${invitationWorkspaceGrant.workspaceId} = ${ws.id} AND ${invitation.status} = 'pending'
    )`
}

function toTeammate(
  row: TeammateRow,
  ws: WorkspaceWithOwner,
  includeInviteTokens: boolean
): WorkspaceTeammate {
  if (row.userId === null) {
    return {
      kind: 'invitation',
      invitationId: row.invitationId,
      email: row.email,
      permissionType: row.permissionType,
      isExternal: row.isExternal,
      ...(includeInviteTokens && row.token ? { token: row.token } : {}),
    }
  }
  const isOwner = row.userId === ws.ownerId
  return {
    kind: 'member',
    userId: row.userId,
    email: row.email,
    name: row.name,
    image: row.image,
    permissionType: row.permissionType,
    isExternal: row.isExternal,
    joinedAt: new Date(row.joinedMs ?? 0).toISOString(),
    roleSource: isOwner ? 'owner' : row.isOrgAdmin ? 'org-admin' : 'explicit',
    isOrgAdmin: row.isOrgAdmin,
    isBilledAccount: row.userId === ws.billedAccountUserId,
  }
}

/**
 * One page of the workspace's members and pending invitations, searched by name or address in
 * the database, so a workspace of thousands sends fifty rows at a time. `includeInheritedAdmins`
 * is `canViewInheritedAdmins` for the viewer.
 */
export async function readTeammatePage(
  ws: WorkspaceWithOwner,
  {
    search,
    cursorKeys,
    includeInheritedAdmins,
    includeInviteTokens,
  }: {
    search?: string
    cursorKeys?: CursorKey[]
    includeInheritedAdmins: boolean
    includeInviteTokens: boolean
  }
): Promise<KeysetPage<WorkspaceTeammate>> {
  const term = search?.trim() || undefined
  const filters = [
    term ? or(searchFilter(sql`t.name`, term), searchFilter(sql`t.email`, term)) : undefined,
    resumeKeyset(TEAMMATE_KEYS, cursorKeys, 'asc'),
  ].filter((filter): filter is SQL => filter !== undefined)
  const rows = await db.execute<TeammateRow>(sql`
    WITH ${memberRows(ws, includeInheritedAdmins)}, ${invitationRows(ws)},
    teammates AS (
      SELECT 0 AS rank, left(lower(coalesce(nullif(name, ''), email)), ${SORT_NAME_LENGTH}) AS sort_name,
        'm:' || user_id AS key, user_id, NULL::text AS invitation_id, email, name, image,
        permission_type, is_external, is_org_admin, joined_at, NULL::text AS token
      FROM members
      UNION ALL
      SELECT 1, left(lower(email), ${SORT_NAME_LENGTH}), 'i:' || invitation_id, NULL, invitation_id,
        email, NULL, NULL, permission_type, is_external, false, NULL, token
      FROM invites
    )
    SELECT t.rank, t.sort_name AS "sortName", t.key, t.user_id AS "userId",
      t.invitation_id AS "invitationId", t.email, t.name, t.image,
      t.permission_type AS "permissionType", t.is_external AS "isExternal",
      t.is_org_admin AS "isOrgAdmin",
      (extract(epoch from t.joined_at) * 1000)::float8 AS "joinedMs", t.token
    FROM teammates t
    ${filters.length ? sql`WHERE ${sql.join(filters, sql` AND `)}` : sql``}
    ORDER BY ${sql.join(keysetOrderBy(TEAMMATE_KEYS, 'asc'), sql`, `)}
    LIMIT ${PAGE_SIZE + 1}
  `)
  const page = keysetPage(TEAMMATE_KEYS, [...rows], PAGE_SIZE)
  return {
    data: page.data.map((row) => toTeammate(row, ws, includeInviteTokens)),
    nextCursorKeys: page.nextCursorKeys,
  }
}
