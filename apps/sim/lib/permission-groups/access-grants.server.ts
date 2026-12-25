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
import { and, asc, eq, exists, gt, inArray, isNull, or, type SQL, sql } from 'drizzle-orm'
import { union } from 'drizzle-orm/pg-core'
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

/** Whether an active member of the current `access_grant` row's directory group is `userId`. */
function inGrantDirectoryGroup(executor: DbOrTx, userId: string): SQL {
  return exists(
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
}

/**
 * Whether `userId`, a column of the surrounding query, holds `targetKey` through a live grant that
 * applies everywhere: the rule {@link loadHeldAccessGrantItems} applies to one person, for a query
 * over many. The holders are read once, not once per row. A null `userId` holds nothing.
 */
export function holdsItemEverywhere(
  executor: DbOrTx,
  organizationId: string,
  targetKey: string,
  userId: SQL,
  now: Date = new Date()
): SQL {
  const givesItemTo = (holder: typeof accessGrantMember.userId | typeof scimUser.userId) =>
    and(
      eq(accessGrant.organizationId, organizationId),
      eq(accessGrant.appliesEverywhere, true),
      eq(accessGrantItem.targetKey, targetKey),
      or(isNull(accessGrant.personalUserId), eq(accessGrant.personalUserId, holder)),
      or(isNull(accessGrant.endsAt), gt(accessGrant.endsAt, now))
    )
  const isMember = (holder: typeof accessGrantMember.userId | typeof scimUser.userId) =>
    and(eq(member.organizationId, accessGrant.organizationId), eq(member.userId, holder))
  const holders = union(
    executor
      .select({ userId: accessGrantMember.userId })
      .from(accessGrant)
      .innerJoin(accessGrantItem, eq(accessGrantItem.grantId, accessGrant.id))
      .innerJoin(accessGrantMember, eq(accessGrantMember.grantId, accessGrant.id))
      .innerJoin(member, isMember(accessGrantMember.userId))
      .where(
        and(
          givesItemTo(accessGrantMember.userId),
          or(isNull(accessGrantMember.endsAt), gt(accessGrantMember.endsAt, now))
        )
      ),
    executor
      .select({ userId: scimUser.userId })
      .from(accessGrant)
      .innerJoin(accessGrantItem, eq(accessGrantItem.grantId, accessGrant.id))
      .innerJoin(accessGrantDirectoryGroup, eq(accessGrantDirectoryGroup.grantId, accessGrant.id))
      .innerJoin(
        scimGroupMember,
        eq(scimGroupMember.groupId, accessGrantDirectoryGroup.scimGroupId)
      )
      .innerJoin(scimUser, eq(scimUser.id, scimGroupMember.scimUserId))
      .innerJoin(member, isMember(scimUser.userId))
      .where(and(givesItemTo(scimUser.userId), eq(scimUser.active, true)))
  ).as('holders')
  return exists(
    executor
      .select({ one: sql`1` })
      .from(holders)
      .where(eq(holders.userId, userId))
  )
}

/**
 * Every item of the live grants that apply to `userId` in `organizationId` at `place`, in one
 * indexed query: one row per item, so at most `MAX_ACCESS_GRANTS_PER_ORGANIZATION` grants of
 * `MAX_ACCESS_GRANT_ITEMS` items each, however many workspaces the place names.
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
  const everywhere = eq(accessGrant.appliesEverywhere, true)
  const inDirectoryGroup = inGrantDirectoryGroup(executor, userId)
  const placeScope =
    place.kind === 'workspaces' ? inArray(accessGrantScope.workspaceId, place.workspaceIds) : null
  const rows = await executor
    .select({
      grantId: accessGrant.id,
      grantName: accessGrant.name,
      reason: accessGrant.reason,
      grantEndsAt: accessGrant.endsAt,
      personalUserId: accessGrant.personalUserId,
      memberEndsAt: accessGrantMember.endsAt,
      viaDirectoryGroup: sql<boolean>`${inDirectoryGroup}`,
      everywhere: accessGrant.appliesEverywhere,
      placeWorkspaceIds: placeScope
        ? sql<
            string[] | null
          >`(select array_agg(${accessGrantScope.workspaceId}) from ${accessGrantScope} where ${accessGrantScope.grantId} = ${accessGrant.id} and ${placeScope})`
        : sql<null>`null`,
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
    .where(
      and(
        eq(accessGrant.organizationId, organizationId),
        or(isNull(accessGrant.personalUserId), eq(accessGrant.personalUserId, userId)),
        or(isNull(accessGrant.endsAt), gt(accessGrant.endsAt, now)),
        exists(
          executor
            .select({ one: sql`1` })
            .from(member)
            .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
        ),
        or(sql`${accessGrantMember.id} is not null`, inDirectoryGroup),
        placeScope ? or(everywhere, exists(scopeRows(placeScope))) : everywhere
      )
    )
    .orderBy(asc(accessGrant.createdAt), asc(accessGrant.id), asc(accessGrantItem.targetKey))

  return rows.map((row) => ({
    grantId: row.grantId,
    grantName: row.grantName,
    reason: row.reason,
    endsAt: row.viaDirectoryGroup ? row.grantEndsAt : earliest(row.memberEndsAt, row.grantEndsAt),
    targetKey: row.targetKey,
    parentKeys: row.parentKeys,
    personal: row.personalUserId !== null,
    workspaceIds: row.everywhere ? null : (row.placeWorkspaceIds ?? []),
  }))
}

function earliest(left: Date | null, right: Date | null): Date | null {
  if (!left) return right
  if (!right) return left
  return left < right ? left : right
}

/**
 * Whether a grant applies at `workspaceId`: one that applies everywhere (`workspaceIds` null)
 * always does; otherwise only in its workspaces, and never outside any workspace (`null`).
 */
export function accessGrantAppliesAt(
  workspaceIds: readonly string[] | null,
  workspaceId: string | null
): boolean {
  return workspaceIds === null || (workspaceId !== null && workspaceIds.includes(workspaceId))
}

/** The held items that apply in `workspaceId`. */
export function accessGrantItemsForWorkspace(
  items: readonly HeldAccessGrantItem[],
  workspaceId: string
): HeldAccessGrantItem[] {
  return items.filter((item) => accessGrantAppliesAt(item.workspaceIds, workspaceId))
}
