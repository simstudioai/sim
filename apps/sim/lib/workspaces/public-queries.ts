import { db } from '@sim/db'
import { member, permissions, user, workspace } from '@sim/db/schema'
import { ORG_ADMIN_ROLES, type PermissionType } from '@sim/platform-authz/workspace'
import { and, asc, eq, exists, gt, inArray, isNull, sql } from 'drizzle-orm'
import { compareCodePoints } from '@/lib/core/utils/collation'
import { accessibleWorkspaceIdsQuery } from '@/lib/workspaces/utils'

export interface PublicWorkspaceDetail {
  id: string
  name: string
  color: string
  logoUrl: string | null
  memberCount: number
  createdAt: Date
  updatedAt: Date
}

export interface WorkspaceMemberRow {
  userId: string
  email: string
  name: string
  image: string | null
  role: PermissionType
  isExternal: boolean
  joinedAt: Date
}

interface QueryWorkspaceMembersOptions {
  limit: number
  afterEmail?: string
  /** Restricts both member sources to one user, for a single-member read. */
  userId?: string
  /** `false` drops organization admins with no grant in the workspace; see `canViewInheritedAdmins`. */
  includeInheritedAdmins: boolean
}

export interface WorkspaceMemberPage {
  members: WorkspaceMemberRow[]
  nextEmail: string | null
}

interface WorkspaceMemberCountRow extends Record<string, unknown> {
  workspaceId: string
  count: number | string
}

async function countWorkspaceMembers(
  workspaceRows: Array<{ id: string; organizationId: string | null }>
): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  if (workspaceRows.length === 0) return counts

  const orgAdminRoles = sql.join(
    ORG_ADMIN_ROLES.map((role) => sql`${role}`),
    sql`, `
  )
  const targets = sql.join(
    workspaceRows.map(({ id, organizationId }) => sql`(${id}::text, ${organizationId}::text)`),
    sql`, `
  )
  const rows = await db.execute<WorkspaceMemberCountRow>(sql`
    WITH targets (workspace_id, organization_id) AS (VALUES ${targets})
    SELECT
      targets.workspace_id AS "workspaceId",
      COUNT(effective_members.user_id)::integer AS count
    FROM targets
    LEFT JOIN LATERAL (
      SELECT ${permissions.userId} AS user_id
      FROM ${permissions}
      WHERE ${permissions.entityType} = 'workspace'
        AND ${permissions.entityId} = targets.workspace_id
      UNION
      SELECT ${member.userId} AS user_id
      FROM ${member}
      WHERE ${member.organizationId} = targets.organization_id
        AND ${member.role} IN (${orgAdminRoles})
    ) AS effective_members ON true
    GROUP BY targets.workspace_id
  `)

  for (const row of rows) {
    const count = Number(row.count)
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error(`Invalid member count for workspace ${row.workspaceId}`)
    }
    counts.set(row.workspaceId, count)
  }

  return counts
}

/**
 * The live workspaces `userId` can access that allow personal API keys, with what the v2 list sorts
 * and gates them by, in one read.
 */
export function listPersonalKeyWorkspaceCandidates(userId: string) {
  return db
    .select({
      id: workspace.id,
      name: workspace.name,
      organizationId: workspace.organizationId,
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt,
    })
    .from(workspace)
    .where(
      and(
        inArray(workspace.id, accessibleWorkspaceIdsQuery(userId)),
        eq(workspace.allowPersonalApiKeys, true)
      )
    )
}

/** Public workspace metadata with all governance and billing identities omitted. */
export async function getPublicWorkspaceDetails(
  workspaceIds: string[]
): Promise<Map<string, PublicWorkspaceDetail>> {
  const details = new Map<string, PublicWorkspaceDetail>()
  if (workspaceIds.length === 0) return details
  const uniqueWorkspaceIds = [...new Set(workspaceIds)]

  const rows = await db
    .select({
      id: workspace.id,
      name: workspace.name,
      color: workspace.color,
      logoUrl: workspace.logoUrl,
      organizationId: workspace.organizationId,
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt,
    })
    .from(workspace)
    .where(and(inArray(workspace.id, uniqueWorkspaceIds), isNull(workspace.archivedAt)))

  const memberCounts = await countWorkspaceMembers(rows)
  for (const row of rows) {
    const memberCount = memberCounts.get(row.id)
    if (memberCount === undefined) {
      throw new Error(`Invalid member count for workspace ${row.id}`)
    }
    details.set(row.id, {
      id: row.id,
      name: row.name,
      color: row.color,
      logoUrl: row.logoUrl,
      memberCount,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })
  }

  return details
}

/** Effective member count of one workspace, counted the way the public detail reports it. */
export async function countPublicWorkspaceMembers(row: {
  id: string
  organizationId: string | null
}): Promise<number> {
  const count = (await countWorkspaceMembers([row])).get(row.id)
  if (count === undefined) throw new Error(`Invalid member count for workspace ${row.id}`)
  return count
}

export async function getPublicWorkspaceDetail(
  workspaceId: string
): Promise<PublicWorkspaceDetail | null> {
  const details = await getPublicWorkspaceDetails([workspaceId])
  return details.get(workspaceId) ?? null
}

/**
 * Returns one email-ordered page of effective workspace members. Explicit
 * grants and inherited organization-admin grants are each bounded in SQL,
 * then merged so a user present in both sources appears once with admin access.
 */
export async function queryPublicWorkspaceMembers(
  workspaceId: string,
  options: QueryWorkspaceMembersOptions
): Promise<WorkspaceMemberPage | null> {
  const [workspaceRow] = await db
    .select({
      ownerId: workspace.ownerId,
      organizationId: workspace.organizationId,
    })
    .from(workspace)
    .where(and(eq(workspace.id, workspaceId), isNull(workspace.archivedAt)))
    .limit(1)

  if (!workspaceRow) return null

  const emailOrder = sql<string>`${user.email} COLLATE "C"`
  const emailCursor = options.afterEmail ? gt(emailOrder, options.afterEmail) : undefined
  const userFilter = options.userId ? eq(user.id, options.userId) : undefined
  const sourceLimit = options.limit + 1
  const hasRelevantOrganizationMembership = workspaceRow.organizationId
    ? sql<boolean>`EXISTS (
        SELECT 1
        FROM ${member}
        WHERE ${member.userId} = ${user.id}
          AND ${member.organizationId} = ${workspaceRow.organizationId}
      )`
    : sql<boolean>`EXISTS (
        SELECT 1
        FROM ${member}
        WHERE ${member.userId} = ${user.id}
      )`

  /** Filtered in SQL because each source is cut to one page: withheld admins must not use it up. */
  const orgAdminGrantFilter = options.includeInheritedAdmins
    ? undefined
    : exists(
        db
          .select({ found: sql`1` })
          .from(permissions)
          .where(
            and(
              eq(permissions.userId, user.id),
              eq(permissions.entityType, 'workspace'),
              eq(permissions.entityId, workspaceId)
            )
          )
      )

  const explicitPromise = db
    .select({
      userId: user.id,
      email: user.email,
      name: user.name,
      image: user.image,
      role: permissions.permissionType,
      joinedAt: permissions.createdAt,
      hasRelevantOrganizationMembership,
    })
    .from(permissions)
    .innerJoin(user, eq(permissions.userId, user.id))
    .where(
      and(
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, workspaceId),
        emailCursor,
        userFilter
      )
    )
    .orderBy(asc(emailOrder))
    .limit(sourceLimit)

  const orgAdminPromise = workspaceRow.organizationId
    ? db
        .select({
          userId: user.id,
          email: user.email,
          name: user.name,
          image: user.image,
          joinedAt: member.createdAt,
        })
        .from(member)
        .innerJoin(user, eq(member.userId, user.id))
        .where(
          and(
            eq(member.organizationId, workspaceRow.organizationId),
            inArray(member.role, [...ORG_ADMIN_ROLES]),
            orgAdminGrantFilter,
            emailCursor,
            userFilter
          )
        )
        .orderBy(asc(emailOrder))
        .limit(sourceLimit)
    : Promise.resolve([])

  const [explicitRows, orgAdminRows] = await Promise.all([explicitPromise, orgAdminPromise])
  const byUserId = new Map<string, WorkspaceMemberRow>()

  for (const row of explicitRows) {
    byUserId.set(row.userId, {
      userId: row.userId,
      email: row.email,
      name: row.name,
      image: row.image,
      role: row.role,
      isExternal:
        row.userId !== workspaceRow.ownerId &&
        (workspaceRow.organizationId
          ? !row.hasRelevantOrganizationMembership
          : row.hasRelevantOrganizationMembership),
      joinedAt: row.joinedAt,
    })
  }

  for (const row of orgAdminRows) {
    const existing = byUserId.get(row.userId)
    if (existing) {
      existing.role = 'admin'
      existing.isExternal = false
      continue
    }
    byUserId.set(row.userId, {
      userId: row.userId,
      email: row.email,
      name: row.name,
      image: row.image,
      role: 'admin',
      isExternal: false,
      joinedAt: row.joinedAt,
    })
  }

  const sorted = Array.from(byUserId.values()).sort((left, right) =>
    compareCodePoints(left.email, right.email)
  )
  const hasMore = sorted.length > options.limit
  const members = sorted.slice(0, options.limit)

  return {
    members,
    nextEmail: hasMore ? (members.at(-1)?.email ?? null) : null,
  }
}

/**
 * One effective member, projected exactly as the roster projects them, or null
 * when the user holds neither an explicit grant nor inherited organization
 * admin access (or the workspace is archived).
 */
export async function getPublicWorkspaceMember(
  workspaceId: string,
  userId: string
): Promise<WorkspaceMemberRow | null> {
  const page = await queryPublicWorkspaceMembers(workspaceId, {
    limit: 1,
    userId,
    includeInheritedAdmins: true,
  })
  return page?.members[0] ?? null
}
