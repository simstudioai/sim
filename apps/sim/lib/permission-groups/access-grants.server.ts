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
  isNotNull,
  isNull,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import type { ApplicableAccessGrantItem } from '@/lib/permission-groups/access-grants'

/**
 * Where grants are read for: outside any workspace, where only grants that apply everywhere
 * count, or in some workspaces of the organization.
 */
export type AccessGrantPlace = { kind: 'account' } | { kind: 'workspaces'; workspaceIds: string[] }

/** A grant item that applies at a place, with the workspaces of the place it applies in. */
export interface HeldAccessGrantItem extends ApplicableAccessGrantItem {
  /** Null when the grant applies everywhere; otherwise the place's workspaces it names. */
  workspaceIds: string[] | null
}

/**
 * Every item of the live grants that apply in `organizationId` at `place`, in one indexed query:
 * one row per item, so at most `MAX_ACCESS_GRANTS_PER_ORGANIZATION` grants of
 * `MAX_ACCESS_GRANT_ITEMS` items each, however many workspaces the place names.
 *
 * A people grant applies to a person it names by hand until their own end date, and to every
 * active member of its directory group, in both cases only while the person belongs to the
 * organization. `userId` is the person acting, whose people grants count; pass `null` when nobody
 * in particular acts, and none do.
 *
 * A workspace grant applies in its workspaces whoever acts there, a person from outside the
 * organization and an automated run included, and never outside them.
 *
 * Either stops the moment the grant itself ends, because expiry is decided here, at read time.
 * Nothing is cached across requests.
 */
export async function loadHeldAccessGrantItems(
  userId: string | null,
  organizationId: string,
  place: AccessGrantPlace,
  executor: DbOrTx = db,
  now: Date = new Date()
): Promise<HeldAccessGrantItem[]> {
  if (place.kind === 'workspaces' ? place.workspaceIds.length === 0 : userId === null) return []
  const scopeRows = (filter?: SQL) =>
    executor
      .select({ one: sql`1` })
      .from(accessGrantScope)
      .where(and(eq(accessGrantScope.grantId, accessGrant.id), filter))
  const everywhere = eq(accessGrant.appliesEverywhere, true)
  const inDirectoryGroup =
    userId === null
      ? sql`false`
      : exists(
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
  const heldByPerson =
    userId === null
      ? undefined
      : and(
          eq(accessGrant.audience, 'people'),
          or(isNull(accessGrant.personalUserId), eq(accessGrant.personalUserId, userId)),
          exists(
            executor
              .select({ one: sql`1` })
              .from(member)
              .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
          ),
          or(isNotNull(accessGrantMember.id), inDirectoryGroup)
        )
  const placeScope =
    place.kind === 'workspaces' ? inArray(accessGrantScope.workspaceId, place.workspaceIds) : null
  /**
   * Only people grants apply everywhere, so with nobody acting the workspace index alone finds the
   * grants, however many personal ones the organization has.
   */
  const appliesAtPlace = placeScope
    ? or(userId === null ? undefined : everywhere, exists(scopeRows(placeScope)))
    : everywhere
  const rows = await executor
    .select({
      grantId: accessGrant.id,
      grantName: accessGrant.name,
      reason: accessGrant.reason,
      grantEndsAt: accessGrant.endsAt,
      personalUserId: accessGrant.personalUserId,
      audience: accessGrant.audience,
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
        userId === null ? sql`false` : eq(accessGrantMember.userId, userId),
        or(isNull(accessGrantMember.endsAt), gt(accessGrantMember.endsAt, now))
      )
    )
    .where(
      and(
        eq(accessGrant.organizationId, organizationId),
        or(isNull(accessGrant.endsAt), gt(accessGrant.endsAt, now)),
        or(eq(accessGrant.audience, 'workspaces'), heldByPerson),
        appliesAtPlace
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
    audience: row.audience,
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

/** The items that apply in `workspaceId`. */
export function accessGrantItemsForWorkspace(
  items: readonly HeldAccessGrantItem[],
  workspaceId: string
): HeldAccessGrantItem[] {
  return items.filter((item) => accessGrantAppliesAt(item.workspaceIds, workspaceId))
}
