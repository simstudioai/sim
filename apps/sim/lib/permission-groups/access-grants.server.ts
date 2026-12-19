import { db } from '@sim/db'
import {
  accessGrant,
  accessGrantDirectoryGroup,
  accessGrantItem,
  accessGrantMember,
  accessGrantScope,
  member,
  scimGroupMember,
  scimUser,
} from '@sim/db/schema'
import {
  and,
  asc,
  eq,
  exists,
  gt,
  inArray,
  isNull,
  notExists,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import type { ApplicableAccessGrantItem } from '@/lib/permission-groups/access-grants'

/**
 * Where a person's grants are read for: outside any workspace, where only grants that apply
 * everywhere count, or in some workspaces of the organization.
 */
export type AccessGrantPlace = { kind: 'account' } | { kind: 'workspaces'; workspaceIds: string[] }

/** A grant item a person holds, with the workspaces of the place it applies in. */
export interface HeldAccessGrantItem extends ApplicableAccessGrantItem {
  /** Null when the grant applies everywhere; otherwise the place's workspaces it names. */
  workspaceIds: string[] | null
}

/**
 * Every item of the live grants that apply to `userId` in `organizationId` at `place`, in one
 * indexed query.
 *
 * A grant applies to a person it names by hand until their own end date, and to every active
 * member of its directory group, in both cases only while the person belongs to the organization
 * and the grant itself has not ended. Expiry is decided here, at read time, so a grant stops
 * applying the moment it ends. Nothing is cached across requests.
 */
export async function loadHeldAccessGrantItems(
  userId: string,
  organizationId: string,
  place: AccessGrantPlace,
  executor: DbOrTx = db,
  now: Date = new Date()
): Promise<HeldAccessGrantItem[]> {
  if (place.kind === 'workspaces' && place.workspaceIds.length === 0) return []
  const scopeRows = (filter?: SQL) =>
    executor
      .select({ one: sql`1` })
      .from(accessGrantScope)
      .where(and(eq(accessGrantScope.grantId, accessGrant.id), filter))
  const everywhere = notExists(scopeRows())
  const inDirectoryGroup = exists(
    executor
      .select({ one: sql`1` })
      .from(accessGrantDirectoryGroup)
      .innerJoin(
        scimGroupMember,
        eq(scimGroupMember.groupId, accessGrantDirectoryGroup.scimGroupId)
      )
      .innerJoin(scimUser, eq(scimUser.id, scimGroupMember.scimUserId))
      .where(
        and(
          eq(accessGrantDirectoryGroup.grantId, accessGrant.id),
          eq(scimUser.userId, userId),
          eq(scimUser.active, true)
        )
      )
  )
  const workspaceIds = place.kind === 'workspaces' ? place.workspaceIds : []
  const rows = await executor
    .select({
      grantId: accessGrant.id,
      grantName: accessGrant.name,
      reason: accessGrant.reason,
      grantEndsAt: accessGrant.endsAt,
      memberEndsAt: accessGrantMember.endsAt,
      viaDirectoryGroup: sql<boolean>`${inDirectoryGroup}`,
      everywhere: sql<boolean>`${everywhere}`,
      scopeWorkspaceId: accessGrantScope.workspaceId,
      targetKey: accessGrantItem.targetKey,
      parentKeys: accessGrantItem.parentKeys,
    })
    .from(accessGrant)
    .innerJoin(accessGrantItem, eq(accessGrantItem.grantId, accessGrant.id))
    .leftJoin(
      accessGrantMember,
      and(
        eq(accessGrantMember.grantId, accessGrant.id),
        eq(accessGrantMember.userId, userId),
        or(isNull(accessGrantMember.endsAt), gt(accessGrantMember.endsAt, now))
      )
    )
    .leftJoin(
      accessGrantScope,
      and(
        eq(accessGrantScope.grantId, accessGrant.id),
        place.kind === 'workspaces'
          ? inArray(accessGrantScope.workspaceId, workspaceIds)
          : sql`false`
      )
    )
    .where(
      and(
        eq(accessGrant.organizationId, organizationId),
        or(isNull(accessGrant.endsAt), gt(accessGrant.endsAt, now)),
        exists(
          executor
            .select({ one: sql`1` })
            .from(member)
            .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
        ),
        or(sql`${accessGrantMember.id} is not null`, inDirectoryGroup),
        place.kind === 'workspaces'
          ? or(everywhere, sql`${accessGrantScope.id} is not null`)
          : everywhere
      )
    )
    .orderBy(asc(accessGrant.createdAt), asc(accessGrant.id), asc(accessGrantItem.targetKey))

  const held = new Map<string, HeldAccessGrantItem>()
  for (const row of rows) {
    const key = `${row.grantId}:${row.targetKey}`
    const existing = held.get(key)
    if (existing) {
      if (existing.workspaceIds && row.scopeWorkspaceId)
        existing.workspaceIds.push(row.scopeWorkspaceId)
      continue
    }
    held.set(key, {
      grantId: row.grantId,
      grantName: row.grantName,
      reason: row.reason,
      endsAt: row.viaDirectoryGroup ? row.grantEndsAt : earliest(row.memberEndsAt, row.grantEndsAt),
      targetKey: row.targetKey,
      parentKeys: row.parentKeys,
      workspaceIds: row.everywhere ? null : row.scopeWorkspaceId ? [row.scopeWorkspaceId] : [],
    })
  }
  return [...held.values()]
}

function earliest(left: Date | null, right: Date | null): Date | null {
  if (!left) return right
  if (!right) return left
  return left < right ? left : right
}

/** The held items that apply in `workspaceId`. */
export function accessGrantItemsForWorkspace(
  items: readonly HeldAccessGrantItem[],
  workspaceId: string
): HeldAccessGrantItem[] {
  return items.filter((item) => !item.workspaceIds || item.workspaceIds.includes(workspaceId))
}
