import { db } from '@sim/db'
import {
  accessGrant,
  type AccessGrantAudience,
  accessGrantDirectoryGroup,
  accessGrantItem,
  accessGrantMember,
  accessGrantScope,
  member,
  permissionAccessRequest,
  permissions,
  scimConnection,
  scimGroup,
  scimGroupMember,
  scimUser,
  user,
  workspace,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import {
  and,
  asc,
  count,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  not,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import {
  MAX_ACCESS_GRANTS_PER_ORGANIZATION,
  MAX_LISTED_ACCESS_GRANT_MEMBERS,
  MAX_LISTED_PERSONAL_ACCESS_GRANTS,
  MAX_PERSONAL_ACCESS_GRANTS_PER_MEMBER,
} from '@/lib/access-grants/constants'
import {
  type CursorKey,
  keysetColumns,
  keysetPage,
  listOrderBy,
  resumeKeyset,
  searchFilter,
  textKey,
} from '@/lib/api/list-query'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import {
  emitOrganizationWebhookEventsTx,
  emitOrganizationWebhookEventTx,
} from '@/lib/organization-webhooks/emit'

/** Who changed a grant, as its audit and webhook events name them; null when Sim did. */
export type AccessGrantActor =
  { kind: 'user'; id: string } | { kind: 'organization_api_key'; id: string } | null

/** One item a grant holds, as stored and as written. */
export interface AccessGrantItemWrite {
  key: string
  /** The item this one was added as a prerequisite of; null when it was given directly. */
  includedForKey: string | null
  parentKeys: string[]
}

const GRANT_COLUMNS = {
  id: accessGrant.id,
  organizationId: accessGrant.organizationId,
  name: accessGrant.name,
  reason: accessGrant.reason,
  audience: accessGrant.audience,
  endsAt: accessGrant.endsAt,
  appliesEverywhere: accessGrant.appliesEverywhere,
  personalUserId: accessGrant.personalUserId,
  createdBy: accessGrant.createdBy,
  createdAt: accessGrant.createdAt,
  updatedAt: accessGrant.updatedAt,
}

export interface AccessGrantDirectoryGroupRef {
  scimGroupId: string
  displayName: string
  memberCount: number
}

export interface AccessGrantSummary {
  id: string
  organizationId: string
  name: string
  reason: string
  /** Whether it gives its items to people, or to its workspaces and every run there. */
  audience: AccessGrantAudience
  endsAt: Date | null
  createdBy: string | null
  createdAt: Date
  updatedAt: Date
  items: AccessGrantItemWrite[]
  /** Whether the grant applies everywhere in the organization, rather than in `workspaceIds`. */
  appliesEverywhere: boolean
  /** The one requester a personal grant was created for by approving their requests. */
  personalUserId: string | null
  /** The workspaces a grant that does not apply everywhere applies in. */
  workspaceIds: string[]
  memberCount: number
  directoryGroup: AccessGrantDirectoryGroupRef | null
}

interface AccessGrantMemberRecord {
  userId: string
  name: string | null
  email: string
  endsAt: Date | null
  addedBy: string | null
  createdAt: Date
}

export interface AccessGrantDetail extends AccessGrantSummary {
  /** The first {@link MAX_LISTED_ACCESS_GRANT_MEMBERS} hand-added people by email. */
  members: AccessGrantMemberRecord[]
  /** Whose approved requests a workspace grant holds, by name; empty for a grant made by hand. */
  requestedBy: AccessGrantRequester[]
}

interface AccessGrantRequester {
  userId: string
  name: string | null
  email: string
  /** Whether they are no longer in the organization or any of the grant's workspaces. */
  left: boolean
}

function actorUserId(actor: AccessGrantActor): string | null {
  return actor?.kind === 'user' ? actor.id : null
}

function webhookActor(actor: AccessGrantActor) {
  return actor ? { kind: actor.kind, id: actor.id } : null
}

/**
 * The organization's shared grants, oldest first, with what each gives and to how many: at most
 * `MAX_ACCESS_GRANTS_PER_ORGANIZATION`. Personal grants, which approvals make one per requester,
 * place and end date, are read per person instead ({@link listPersonalAccessGrantRecords}).
 */
export async function listAccessGrantRecords(
  organizationId: string,
  executor: DbOrTx = db
): Promise<AccessGrantSummary[]> {
  const grants = await executor
    .select(GRANT_COLUMNS)
    .from(accessGrant)
    .where(and(eq(accessGrant.organizationId, organizationId), isNull(accessGrant.personalUserId)))
    .orderBy(asc(accessGrant.createdAt), asc(accessGrant.id))
  return attachGrantParts(grants, executor)
}

/**
 * One member's personal grants, oldest first: at most `MAX_PERSONAL_ACCESS_GRANTS_PER_MEMBER`,
 * which {@link insertAccessGrantRecord} enforces, so the list is always whole.
 */
export async function listPersonalAccessGrantRecords(
  organizationId: string,
  userId: string,
  executor: DbOrTx = db
): Promise<AccessGrantSummary[]> {
  const grants = await executor
    .select(GRANT_COLUMNS)
    .from(accessGrant)
    .where(
      and(eq(accessGrant.organizationId, organizationId), eq(accessGrant.personalUserId, userId))
    )
    .orderBy(asc(accessGrant.createdAt), asc(accessGrant.id))
  return attachGrantParts(grants, executor)
}

/**
 * The personal grants that give `itemKey` at `workspaceId` (outside any workspace when null)
 * right now: not ended, applying there, and naming a person whose access has not ended. Oldest
 * first, at most `MAX_LISTED_PERSONAL_ACCESS_GRANTS`; `truncated` says more match.
 */
export async function listPersonalAccessGrantsHoldingItem(
  organizationId: string,
  itemKey: string,
  workspaceId: string | null,
  executor: DbOrTx = db,
  now: Date = new Date()
): Promise<{ grants: AccessGrantSummary[]; truncated: boolean }> {
  const rows = await executor
    .select(GRANT_COLUMNS)
    .from(accessGrant)
    .where(
      and(
        eq(accessGrant.organizationId, organizationId),
        isNotNull(accessGrant.personalUserId),
        or(isNull(accessGrant.endsAt), gt(accessGrant.endsAt, now)),
        exists(
          executor
            .select({ one: sql`1` })
            .from(accessGrantItem)
            .where(
              and(
                eq(accessGrantItem.grantId, accessGrant.id),
                eq(accessGrantItem.targetKey, itemKey)
              )
            )
        ),
        exists(
          executor
            .select({ one: sql`1` })
            .from(accessGrantMember)
            .where(
              and(
                eq(accessGrantMember.grantId, accessGrant.id),
                or(isNull(accessGrantMember.endsAt), gt(accessGrantMember.endsAt, now))
              )
            )
        ),
        workspaceId === null
          ? eq(accessGrant.appliesEverywhere, true)
          : or(
              eq(accessGrant.appliesEverywhere, true),
              exists(
                executor
                  .select({ one: sql`1` })
                  .from(accessGrantScope)
                  .where(
                    and(
                      eq(accessGrantScope.grantId, accessGrant.id),
                      eq(accessGrantScope.workspaceId, workspaceId)
                    )
                  )
              )
            )
      )
    )
    .orderBy(asc(accessGrant.createdAt), asc(accessGrant.id))
    .limit(MAX_LISTED_PERSONAL_ACCESS_GRANTS + 1)
  const truncated = rows.length > MAX_LISTED_PERSONAL_ACCESS_GRANTS
  return {
    grants: await attachGrantParts(rows.slice(0, MAX_LISTED_PERSONAL_ACCESS_GRANTS), executor),
    truncated,
  }
}

/** Whether the organization holds this grant. */
export async function accessGrantExists(
  executor: DbOrTx,
  organizationId: string,
  grantId: string
): Promise<boolean> {
  const [row] = await executor
    .select({ id: accessGrant.id })
    .from(accessGrant)
    .where(and(eq(accessGrant.id, grantId), eq(accessGrant.organizationId, organizationId)))
    .limit(1)
  return Boolean(row)
}

export interface AccessGrantMemberPageOptions {
  search?: string
  limit?: number
  cursorKeys?: CursorKey[]
}

type GrantMemberRow = { userId: string; email: string }
const GRANT_MEMBER_KEYS = [
  textKey<GrantMemberRow>(user.email, (row) => row.email),
  textKey<GrantMemberRow>(accessGrantMember.userId, (row) => row.userId),
]

/** A grant's hand-added people by email, a page at a time, narrowed by name or email. */
export async function listAccessGrantMemberRecords(
  grantId: string,
  options: AccessGrantMemberPageOptions,
  executor: DbOrTx = db
) {
  const query = executor
    .select({
      userId: accessGrantMember.userId,
      name: user.name,
      email: user.email,
      endsAt: accessGrantMember.endsAt,
      addedBy: accessGrantMember.addedBy,
      createdAt: accessGrantMember.createdAt,
    })
    .from(accessGrantMember)
    .innerJoin(user, eq(user.id, accessGrantMember.userId))
    .where(
      and(
        eq(accessGrantMember.grantId, grantId),
        options.search
          ? or(searchFilter(user.name, options.search), searchFilter(user.email, options.search))
          : undefined,
        resumeKeyset(GRANT_MEMBER_KEYS, options.cursorKeys, 'asc')
      )
    )
    .orderBy(...listOrderBy(keysetColumns(GRANT_MEMBER_KEYS), 'asc'))
  return keysetPage(
    GRANT_MEMBER_KEYS,
    await (options.limit === undefined ? query : query.limit(options.limit + 1)),
    options.limit
  )
}

/** One grant of the organization with its hand-added people, or null. */
export async function readAccessGrantRecord(
  organizationId: string,
  grantId: string,
  executor: DbOrTx = db
): Promise<AccessGrantDetail | null> {
  const [grant] = await executor
    .select(GRANT_COLUMNS)
    .from(accessGrant)
    .where(and(eq(accessGrant.id, grantId), eq(accessGrant.organizationId, organizationId)))
    .limit(1)
  if (!grant) return null
  const [[summary], members, requestedBy] = await Promise.all([
    attachGrantParts([grant], executor),
    executor
      .select({
        userId: accessGrantMember.userId,
        name: user.name,
        email: user.email,
        endsAt: accessGrantMember.endsAt,
        addedBy: accessGrantMember.addedBy,
        createdAt: accessGrantMember.createdAt,
      })
      .from(accessGrantMember)
      .innerJoin(user, eq(user.id, accessGrantMember.userId))
      .where(eq(accessGrantMember.grantId, grantId))
      .orderBy(asc(user.email), asc(accessGrantMember.userId))
      .limit(MAX_LISTED_ACCESS_GRANT_MEMBERS),
    grant.audience === 'workspaces' ? loadGrantRequesters(organizationId, grantId, executor) : [],
  ])
  return { ...summary, members, requestedBy }
}

/** The people whose approved requests put items on a workspace grant. */
function loadGrantRequesters(
  organizationId: string,
  grantId: string,
  executor: DbOrTx
): Promise<AccessGrantRequester[]> {
  return executor
    .selectDistinct({
      userId: user.id,
      name: user.name,
      email: user.email,
      left: sql<boolean>`NOT ${exists(
        executor
          .select({ id: member.id })
          .from(member)
          .where(and(eq(member.organizationId, organizationId), eq(member.userId, user.id)))
      )} AND NOT ${exists(
        executor
          .select({ id: permissions.id })
          .from(permissions)
          .innerJoin(accessGrantScope, eq(accessGrantScope.workspaceId, permissions.entityId))
          .where(
            and(
              eq(permissions.entityType, 'workspace'),
              eq(permissions.userId, user.id),
              eq(accessGrantScope.grantId, grantId)
            )
          )
      )}`,
    })
    .from(permissionAccessRequest)
    .innerJoin(user, eq(user.id, permissionAccessRequest.requesterId))
    .where(
      and(
        eq(permissionAccessRequest.organizationId, organizationId),
        eq(permissionAccessRequest.status, 'fulfilled'),
        sql`${permissionAccessRequest.decision} #>> '{grant,id}' = ${grantId}`
      )
    )
    .orderBy(asc(user.name), asc(user.id))
    .limit(MAX_LISTED_ACCESS_GRANT_MEMBERS)
}

async function attachGrantParts(
  grants: Omit<AccessGrantSummary, 'items' | 'workspaceIds' | 'memberCount' | 'directoryGroup'>[],
  executor: DbOrTx
): Promise<AccessGrantSummary[]> {
  if (grants.length === 0) return []
  const grantIds = grants.map((grant) => grant.id)
  const [items, scopes, memberCounts, directoryGroups] = await Promise.all([
    executor
      .select({
        grantId: accessGrantItem.grantId,
        key: accessGrantItem.targetKey,
        includedForKey: accessGrantItem.includedForKey,
        parentKeys: accessGrantItem.parentKeys,
      })
      .from(accessGrantItem)
      .where(inArray(accessGrantItem.grantId, grantIds))
      .orderBy(asc(accessGrantItem.createdAt), asc(accessGrantItem.targetKey)),
    executor
      .select({ grantId: accessGrantScope.grantId, workspaceId: accessGrantScope.workspaceId })
      .from(accessGrantScope)
      .where(inArray(accessGrantScope.grantId, grantIds))
      .orderBy(asc(accessGrantScope.workspaceId)),
    executor
      .select({ grantId: accessGrantMember.grantId, total: count() })
      .from(accessGrantMember)
      .where(inArray(accessGrantMember.grantId, grantIds))
      .groupBy(accessGrantMember.grantId),
    executor
      .select({
        grantId: accessGrantDirectoryGroup.grantId,
        scimGroupId: accessGrantDirectoryGroup.scimGroupId,
        displayName: scimGroup.displayName,
        memberCount: sql<number>`(
          select count(*)::int from ${scimGroupMember}
          inner join ${scimUser} on ${scimUser.id} = ${scimGroupMember.scimUserId}
          where ${scimGroupMember.groupId} = ${accessGrantDirectoryGroup.scimGroupId}
            and ${scimUser.active}
        )`,
      })
      .from(accessGrantDirectoryGroup)
      .innerJoin(scimGroup, eq(scimGroup.id, accessGrantDirectoryGroup.scimGroupId))
      .where(inArray(accessGrantDirectoryGroup.grantId, grantIds)),
  ])
  const itemsByGrant = groupBy(items, (item) => item.grantId)
  const scopesByGrant = groupBy(scopes, (scope) => scope.grantId)
  const memberCountByGrant = new Map(memberCounts.map((row) => [row.grantId, row.total]))
  const directoryGroupByGrant = new Map(directoryGroups.map((row) => [row.grantId, row]))
  return grants.map((grant) => {
    const directoryGroup = directoryGroupByGrant.get(grant.id)
    return {
      ...grant,
      items: (itemsByGrant.get(grant.id) ?? []).map(({ grantId, ...item }) => item),
      workspaceIds: (scopesByGrant.get(grant.id) ?? []).map((scope) => scope.workspaceId),
      memberCount: memberCountByGrant.get(grant.id) ?? 0,
      directoryGroup: directoryGroup
        ? {
            scimGroupId: directoryGroup.scimGroupId,
            displayName: directoryGroup.displayName,
            memberCount: directoryGroup.memberCount,
          }
        : null,
    }
  })
}

function groupBy<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const grouped = new Map<string, T[]>()
  for (const row of rows) {
    const key = keyOf(row)
    const list = grouped.get(key)
    if (list) list.push(row)
    else grouped.set(key, [row])
  }
  return grouped
}

/** Refuses a workspace that is not an active workspace of the organization. */
export async function requireOrganizationWorkspaces(
  executor: DbOrTx,
  organizationId: string,
  workspaceIds: readonly string[]
): Promise<void> {
  if (workspaceIds.length === 0) return
  const rows = await executor
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        inArray(workspace.id, [...workspaceIds]),
        eq(workspace.organizationId, organizationId),
        isNull(workspace.archivedAt)
      )
    )
  if (rows.length !== new Set(workspaceIds).size)
    throw new OrchestrationError(
      'validation',
      'Every workspace must be an active workspace of this organization'
    )
}

/** Whether `userId` belongs to the organization, which every person a grant names must. */
export async function isOrganizationMember(
  executor: DbOrTx,
  organizationId: string,
  userId: string
): Promise<boolean> {
  const [row] = await executor
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
    .limit(1)
  return Boolean(row)
}

/** The name and email of an organization member, or null when `userId` is not one. */
export async function readOrganizationMemberIdentity(
  executor: DbOrTx,
  organizationId: string,
  userId: string
): Promise<{ name: string | null; email: string } | null> {
  const [row] = await executor
    .select({ name: user.name, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
    .limit(1)
  return row ?? null
}

/** Refuses anyone who is not a current member of the organization. */
async function requireOrganizationMembers(
  executor: DbOrTx,
  organizationId: string,
  userIds: readonly string[]
): Promise<void> {
  if (userIds.length === 0) return
  const rows = await executor
    .select({ userId: member.userId })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), inArray(member.userId, [...userIds])))
  if (rows.length !== new Set(userIds).size)
    throw new OrchestrationError(
      'validation',
      'Grants can only name people who are members of this organization'
    )
}

/** Refuses a directory group the organization's own SCIM connection did not provision. */
async function requireOrganizationDirectoryGroup(
  executor: DbOrTx,
  organizationId: string,
  scimGroupId: string
): Promise<void> {
  const [row] = await executor
    .select({ id: scimGroup.id })
    .from(scimGroup)
    .innerJoin(scimConnection, eq(scimConnection.id, scimGroup.connectionId))
    .where(and(eq(scimGroup.id, scimGroupId), eq(scimConnection.organizationId, organizationId)))
    .limit(1)
  if (!row)
    throw new OrchestrationError(
      'validation',
      'The directory group must be one your organization’s directory provisioned'
    )
}

export interface AccessGrantWrite {
  audience: AccessGrantAudience
  /** Set only by access-request approval, for a personal grant; see `access_grant`. */
  personalUserId?: string
  /** Set only by access-request approval, for a workspace grant it can reuse. */
  fromRequests?: boolean
  name: string
  reason: string
  endsAt: Date | null
  items: AccessGrantItemWrite[]
  workspaceIds: string[]
  directoryGroupId: string | null
}

/** Whether the organization holds as many grants as it may, personal ones aside. */
export async function isAtSharedAccessGrantCap(
  executor: DbOrTx,
  organizationId: string
): Promise<boolean> {
  const [{ total }] = await executor
    .select({ total: count() })
    .from(accessGrant)
    .where(and(eq(accessGrant.organizationId, organizationId), isNull(accessGrant.personalUserId)))
  return total >= MAX_ACCESS_GRANTS_PER_ORGANIZATION
}

/** Inserts a grant with its items, workspaces and directory group, and announces it. */
export async function insertAccessGrantRecord(
  tx: DbOrTx,
  organizationId: string,
  actor: AccessGrantActor,
  write: AccessGrantWrite,
  now: Date = new Date()
): Promise<string> {
  if (write.personalUserId) {
    if (await isAtPersonalAccessGrantCap(tx, organizationId, write.personalUserId))
      throw new OrchestrationError('conflict', PERSONAL_ACCESS_GRANT_CAP_MESSAGE)
  } else if (await isAtSharedAccessGrantCap(tx, organizationId)) {
    throw write.fromRequests
      ? new OrchestrationError('conflict', REQUESTED_WORKSPACE_GRANT_CAP_MESSAGE)
      : new OrchestrationError(
          'validation',
          `An organization can hold at most ${MAX_ACCESS_GRANTS_PER_ORGANIZATION} grants; add people to an existing grant instead`
        )
  }
  if (write.personalUserId && write.directoryGroupId) throw personalDirectoryGroupError()
  requireAudienceShape(write.audience, write)
  await requireOrganizationWorkspaces(tx, organizationId, write.workspaceIds)
  if (write.directoryGroupId)
    await requireOrganizationDirectoryGroup(tx, organizationId, write.directoryGroupId)
  const grantId = generateId()
  await tx.insert(accessGrant).values({
    id: grantId,
    organizationId,
    name: write.name,
    reason: write.reason,
    audience: write.audience,
    endsAt: write.endsAt,
    appliesEverywhere: write.workspaceIds.length === 0,
    personalUserId: write.personalUserId ?? null,
    fromRequests: write.fromRequests ?? false,
    createdBy: actorUserId(actor),
    createdAt: now,
    updatedAt: now,
  })
  await replaceGrantItems(tx, grantId, write.items, now)
  await replaceGrantScope(tx, grantId, write.workspaceIds, now)
  if (write.directoryGroupId)
    await tx.insert(accessGrantDirectoryGroup).values({
      grantId,
      scimGroupId: write.directoryGroupId,
      addedBy: actorUserId(actor),
      createdAt: now,
    })
  await emitOrganizationWebhookEventTx(tx, {
    organizationId,
    type: 'access_grant.created',
    data: { accessGrantId: grantId, changedBy: webhookActor(actor) },
  })
  return grantId
}

/**
 * Changes the named parts of a grant, and announces the change when there is one. Whom it is for
 * never changes: automated runs would silently gain or lose what it gives.
 */
export async function updateAccessGrantRecord(
  tx: DbOrTx,
  organizationId: string,
  grantId: string,
  actor: AccessGrantActor,
  changes: Partial<Omit<AccessGrantWrite, 'audience' | 'personalUserId' | 'fromRequests'>>,
  now: Date = new Date()
): Promise<void> {
  const { personalUserId, audience } = await requireGrantForUpdate(tx, organizationId, grantId)
  if (personalUserId && changes.directoryGroupId) throw personalDirectoryGroupError()
  requireAudienceShape(audience, changes)
  if (changes.workspaceIds)
    await requireOrganizationWorkspaces(tx, organizationId, changes.workspaceIds)
  if (changes.directoryGroupId)
    await requireOrganizationDirectoryGroup(tx, organizationId, changes.directoryGroupId)
  await tx
    .update(accessGrant)
    .set({
      ...(changes.name !== undefined ? { name: changes.name } : {}),
      ...(changes.reason !== undefined ? { reason: changes.reason } : {}),
      ...(changes.endsAt !== undefined ? { endsAt: changes.endsAt } : {}),
      ...(changes.workspaceIds ? { appliesEverywhere: changes.workspaceIds.length === 0 } : {}),
      updatedAt: now,
    })
    .where(eq(accessGrant.id, grantId))
  if (changes.items) await replaceGrantItems(tx, grantId, changes.items, now)
  if (changes.workspaceIds) await replaceGrantScope(tx, grantId, changes.workspaceIds, now)
  if (changes.directoryGroupId !== undefined) {
    await tx.delete(accessGrantDirectoryGroup).where(eq(accessGrantDirectoryGroup.grantId, grantId))
    if (changes.directoryGroupId)
      await tx.insert(accessGrantDirectoryGroup).values({
        grantId,
        scimGroupId: changes.directoryGroupId,
        addedBy: actorUserId(actor),
        createdAt: now,
      })
  }
  await emitOrganizationWebhookEventTx(tx, {
    organizationId,
    type: 'access_grant.updated',
    data: { accessGrantId: grantId, changedBy: webhookActor(actor) },
  })
}

/** Deletes a grant and announces it; what it gave stops at the next request or run. */
export async function deleteAccessGrantRecord(
  tx: DbOrTx,
  organizationId: string,
  grantId: string,
  actor: AccessGrantActor
): Promise<void> {
  await requireGrantForUpdate(tx, organizationId, grantId)
  await tx.delete(accessGrant).where(eq(accessGrant.id, grantId))
  await emitOrganizationWebhookEventTx(tx, {
    organizationId,
    type: 'access_grant.deleted',
    data: { accessGrantId: grantId, changedBy: webhookActor(actor) },
  })
}

/**
 * Names people on a grant, each until their own end date; someone already on it is left as they
 * are. Every person must belong to the organization. Returns the people it named.
 */
export async function insertAccessGrantMembers(
  tx: DbOrTx,
  organizationId: string,
  grantId: string,
  actor: AccessGrantActor,
  people: readonly { userId: string; endsAt: Date | null }[],
  now: Date = new Date()
): Promise<string[]> {
  const { personalUserId, audience } = await requireGrantForUpdate(tx, organizationId, grantId)
  if (audience === 'workspaces') throw workspaceGrantNamesNobodyError()
  if (personalUserId && people.some((person) => person.userId !== personalUserId))
    throw new OrchestrationError(
      'validation',
      'A personal grant names only the person it was made for; use a shared grant for others'
    )
  await requireOrganizationMembers(
    tx,
    organizationId,
    people.map((person) => person.userId)
  )
  const unique = [...new Map(people.map((person) => [person.userId, person])).values()]
  if (unique.length === 0) return []
  const inserted = await tx
    .insert(accessGrantMember)
    .values(
      unique.map((person) => ({
        id: generateId(),
        grantId,
        userId: person.userId,
        endsAt: person.endsAt,
        addedBy: actorUserId(actor),
        createdAt: now,
      }))
    )
    .onConflictDoNothing({ target: [accessGrantMember.grantId, accessGrantMember.userId] })
    .returning({ userId: accessGrantMember.userId, endsAt: accessGrantMember.endsAt })
  if (inserted.length === 0) return []
  await touchAccessGrants(tx, [grantId], now)
  await emitOrganizationWebhookEventsTx(
    tx,
    organizationId,
    inserted.map((person) => ({
      type: 'access_grant.member.added' as const,
      data: {
        accessGrantId: grantId,
        userId: person.userId,
        endsAt: person.endsAt?.toISOString() ?? null,
        changedBy: webhookActor(actor),
      },
    }))
  )
  return inserted.map((person) => person.userId)
}

/** Changes when a person's access through a grant ends. False when they are not on it. */
export async function updateAccessGrantMemberEndsAt(
  tx: DbOrTx,
  organizationId: string,
  grantId: string,
  userId: string,
  endsAt: Date | null,
  actor: AccessGrantActor,
  now: Date = new Date()
): Promise<boolean> {
  await requireGrantForUpdate(tx, organizationId, grantId)
  const updated = await tx
    .update(accessGrantMember)
    .set({ endsAt })
    .where(and(eq(accessGrantMember.grantId, grantId), eq(accessGrantMember.userId, userId)))
    .returning({ id: accessGrantMember.id })
  if (updated.length === 0) return false
  await touchAccessGrants(tx, [grantId], now)
  await emitOrganizationWebhookEventTx(tx, {
    organizationId,
    type: 'access_grant.member.added',
    data: {
      accessGrantId: grantId,
      userId,
      endsAt: endsAt?.toISOString() ?? null,
      changedBy: webhookActor(actor),
    },
  })
  return true
}

/** Takes a person off a grant. False when they were not on it. */
export async function deleteAccessGrantMember(
  tx: DbOrTx,
  organizationId: string,
  grantId: string,
  userId: string,
  actor: AccessGrantActor,
  now: Date = new Date()
): Promise<boolean> {
  await requireGrantForUpdate(tx, organizationId, grantId)
  const removed = await tx
    .delete(accessGrantMember)
    .where(and(eq(accessGrantMember.grantId, grantId), eq(accessGrantMember.userId, userId)))
    .returning({ id: accessGrantMember.id })
  if (removed.length === 0) return false
  await touchAccessGrants(tx, [grantId], now)
  await emitOrganizationWebhookEventTx(tx, {
    organizationId,
    type: 'access_grant.member.removed',
    data: { accessGrantId: grantId, userId, changedBy: webhookActor(actor) },
  })
  return true
}

/**
 * Takes a departing member off every grant of the organization they leave, and deletes their
 * personal grants, which name no one else. Grants already apply only to current members; this
 * keeps a rejoining member from silently regaining them, and from finding their personal-grant
 * allowance spent.
 */
export async function removeOrganizationMemberFromAccessGrants(
  tx: DbOrTx,
  organizationId: string,
  userId: string,
  now: Date = new Date()
): Promise<void> {
  const deleted = await tx
    .delete(accessGrant)
    .where(
      and(eq(accessGrant.organizationId, organizationId), eq(accessGrant.personalUserId, userId))
    )
    .returning({ id: accessGrant.id })
  await emitOrganizationWebhookEventsTx(
    tx,
    organizationId,
    deleted.map(({ id }) => ({
      type: 'access_grant.deleted' as const,
      data: { accessGrantId: id, changedBy: null },
    }))
  )
  const removed = await tx
    .delete(accessGrantMember)
    .where(
      and(
        eq(accessGrantMember.userId, userId),
        inArray(
          accessGrantMember.grantId,
          tx
            .select({ id: accessGrant.id })
            .from(accessGrant)
            .where(eq(accessGrant.organizationId, organizationId))
        )
      )
    )
    .returning({ grantId: accessGrantMember.grantId })
  await touchAccessGrants(
    tx,
    removed.map(({ grantId }) => grantId),
    now
  )
  await emitOrganizationWebhookEventsTx(
    tx,
    organizationId,
    removed.map(({ grantId }) => ({
      type: 'access_grant.member.removed' as const,
      data: { accessGrantId: grantId, userId, changedBy: null },
    }))
  )
}

/**
 * Drops workspaces from the grants of the organization they leave. A grant never applies outside
 * its organization anyway; this keeps the old organization's grants from naming them, and from
 * applying there again should they return.
 */
export async function removeWorkspacesFromAccessGrants(
  tx: DbOrTx,
  organizationId: string,
  workspaceIds: readonly string[],
  now: Date = new Date()
): Promise<void> {
  if (workspaceIds.length === 0) return
  const removed = await tx
    .delete(accessGrantScope)
    .where(
      and(
        inArray(accessGrantScope.workspaceId, [...workspaceIds]),
        inArray(
          accessGrantScope.grantId,
          tx
            .select({ id: accessGrant.id })
            .from(accessGrant)
            .where(eq(accessGrant.organizationId, organizationId))
        )
      )
    )
    .returning({ grantId: accessGrantScope.grantId })
  if (removed.length === 0) return
  const grantIds = [...new Set(removed.map(({ grantId }) => grantId))]
  /** `applies_everywhere` stays false, so a grant that loses its last workspace applies nowhere. */
  await touchAccessGrants(tx, grantIds, now)
  await emitOrganizationWebhookEventsTx(
    tx,
    organizationId,
    grantIds.map((grantId) => ({
      type: 'access_grant.updated' as const,
      data: { accessGrantId: grantId, changedBy: null },
    }))
  )
}

/** Marks grants changed: one statement for every grant a mutation touched. */
async function touchAccessGrants(
  tx: DbOrTx,
  grantIds: readonly string[],
  now: Date
): Promise<void> {
  if (grantIds.length === 0) return
  await tx
    .update(accessGrant)
    .set({ updatedAt: now })
    .where(inArray(accessGrant.id, [...new Set(grantIds)]))
}

function personalDirectoryGroupError(): OrchestrationError {
  return new OrchestrationError(
    'validation',
    'A personal grant names only the person it was made for; use a shared grant for a directory group'
  )
}

function workspaceGrantNamesNobodyError(): OrchestrationError {
  return new OrchestrationError(
    'validation',
    'A workspace grant is for everyone working in its workspaces, so it takes no people or directory group'
  )
}

/**
 * Refuses a workspace grant that names a directory group or no workspace; no places leave it as is.
 */
function requireAudienceShape(
  audience: AccessGrantAudience,
  shape: Partial<Pick<AccessGrantWrite, 'workspaceIds' | 'directoryGroupId'>>
): void {
  if (audience !== 'workspaces') return
  if (shape.directoryGroupId) throw workspaceGrantNamesNobodyError()
  if (shape.workspaceIds?.length === 0)
    throw new OrchestrationError(
      'validation',
      'A workspace grant applies only in the workspaces it names, so it cannot apply everywhere'
    )
}

/** Locks the grant row so concurrent writes to one grant apply one after the other. */
async function requireGrantForUpdate(
  tx: DbOrTx,
  organizationId: string,
  grantId: string
): Promise<{ personalUserId: string | null; audience: AccessGrantAudience }> {
  const [grant] = await tx
    .select({ personalUserId: accessGrant.personalUserId, audience: accessGrant.audience })
    .from(accessGrant)
    .where(and(eq(accessGrant.id, grantId), eq(accessGrant.organizationId, organizationId)))
    .for('update')
    .limit(1)
  if (!grant) throw new OrchestrationError('not_found', 'Grant not found')
  return grant
}

async function replaceGrantItems(
  tx: DbOrTx,
  grantId: string,
  items: readonly AccessGrantItemWrite[],
  now: Date
): Promise<void> {
  await tx.delete(accessGrantItem).where(eq(accessGrantItem.grantId, grantId))
  if (items.length === 0) return
  await tx.insert(accessGrantItem).values(
    items.map((item) => ({
      id: generateId(),
      grantId,
      targetKey: item.key,
      includedForKey: item.includedForKey,
      parentKeys: item.parentKeys,
      createdAt: now,
    }))
  )
}

async function replaceGrantScope(
  tx: DbOrTx,
  grantId: string,
  workspaceIds: readonly string[],
  now: Date
): Promise<void> {
  await tx.delete(accessGrantScope).where(eq(accessGrantScope.grantId, grantId))
  const unique = [...new Set(workspaceIds)]
  if (unique.length === 0) return
  await tx
    .insert(accessGrantScope)
    .values(
      unique.map((workspaceId) => ({ id: generateId(), grantId, workspaceId, createdAt: now }))
    )
}

/** Why approving for a workspace cannot make the grant it needs: the organization is at its cap. */
export const REQUESTED_WORKSPACE_GRANT_CAP_MESSAGE = `The organization already holds ${MAX_ACCESS_GRANTS_PER_ORGANIZATION} grants, the most it may hold. Delete one, or change the group instead.`

/** Why approval can't make another personal grant for a member at the cap. */
export const PERSONAL_ACCESS_GRANT_CAP_MESSAGE = `The requester already holds ${MAX_PERSONAL_ACCESS_GRANTS_PER_MEMBER} personal grants, the most a member may hold. Delete one of their personal grants, or add them to a shared grant.`

/** Whether `userId` holds as many personal grants as a member may. */
export async function isAtPersonalAccessGrantCap(
  executor: DbOrTx,
  organizationId: string,
  userId: string
): Promise<boolean> {
  const [{ total }] = await executor
    .select({ total: count() })
    .from(accessGrant)
    .where(
      and(eq(accessGrant.organizationId, organizationId), eq(accessGrant.personalUserId, userId))
    )
  return total >= MAX_PERSONAL_ACCESS_GRANTS_PER_MEMBER
}

/** A grant approvals reuse, with the item keys it holds. */
interface ReusableAccessGrant {
  id: string
  name: string
  itemKeys: string[]
}

/** Matches grants whose workspaces are exactly `workspaceId`, or everywhere when it is null. */
function appliesExactlyIn(executor: DbOrTx, workspaceId: string | null): SQL | undefined {
  const scopeAt = (condition: SQL | undefined) =>
    exists(
      executor
        .select({ one: sql`1` })
        .from(accessGrantScope)
        .where(and(eq(accessGrantScope.grantId, accessGrant.id), condition))
    )
  return workspaceId === null
    ? and(eq(accessGrant.appliesEverywhere, true), not(scopeAt(undefined)))
    : and(
        eq(accessGrant.appliesEverywhere, false),
        scopeAt(eq(accessGrantScope.workspaceId, workspaceId)),
        not(scopeAt(ne(accessGrantScope.workspaceId, workspaceId)))
      )
}

/** The first of `candidates` whose items leave room, by `fits`. */
async function firstWithRoom(
  executor: DbOrTx,
  candidates: readonly { id: string; name: string }[],
  fits: (itemKeys: readonly string[]) => boolean
): Promise<ReusableAccessGrant | null> {
  if (candidates.length === 0) return null
  const items = await executor
    .select({ grantId: accessGrantItem.grantId, key: accessGrantItem.targetKey })
    .from(accessGrantItem)
    .where(
      inArray(
        accessGrantItem.grantId,
        candidates.map((candidate) => candidate.id)
      )
    )
  const keysByGrant = new Map<string, string[]>()
  for (const item of items)
    keysByGrant.set(item.grantId, [...(keysByGrant.get(item.grantId) ?? []), item.key])
  for (const candidate of candidates) {
    const itemKeys = keysByGrant.get(candidate.id) ?? []
    if (fits(itemKeys)) return { id: candidate.id, name: candidate.name, itemKeys }
  }
  return null
}

/**
 * The personal grant approval reuses for `userId` at a place: created for them alone, applying
 * exactly there (everywhere for `workspaceId` null), with their access through it ending at
 * `endsAt` (any end, when `endsAt` is undefined), so items approved later end when theirs do,
 * and with room for what `fits` asks. Null when there is none yet, or every one is full.
 */
export async function findPersonalAccessGrant(
  executor: DbOrTx,
  organizationId: string,
  userId: string,
  workspaceId: string | null,
  endsAt: Date | null | undefined,
  fits: (itemKeys: readonly string[]) => boolean
): Promise<ReusableAccessGrant | null> {
  const candidates = await executor
    .select({ id: accessGrant.id, name: accessGrant.name })
    .from(accessGrant)
    .innerJoin(
      accessGrantMember,
      and(eq(accessGrantMember.grantId, accessGrant.id), eq(accessGrantMember.userId, userId))
    )
    .where(
      and(
        eq(accessGrant.organizationId, organizationId),
        eq(accessGrant.personalUserId, userId),
        isNull(accessGrant.endsAt),
        endsAt === undefined
          ? undefined
          : endsAt === null
            ? isNull(accessGrantMember.endsAt)
            : eq(accessGrantMember.endsAt, endsAt),
        appliesExactlyIn(executor, workspaceId)
      )
    )
    .orderBy(asc(accessGrant.createdAt), asc(accessGrant.id))
  return firstWithRoom(executor, candidates, fits)
}

/**
 * The workspace grant earlier approvals made for exactly this workspace and end date, oldest
 * first, with room by `fits`. `undefined` accepts any end date still ahead. One an administrator
 * made is never returned, so approving a request never changes it.
 */
export async function findRequestedWorkspaceGrant(
  executor: DbOrTx,
  organizationId: string,
  workspaceId: string,
  endsAt: Date | null | undefined,
  fits: (itemKeys: readonly string[]) => boolean
): Promise<ReusableAccessGrant | null> {
  const candidates = await executor
    .select({ id: accessGrant.id, name: accessGrant.name })
    .from(accessGrant)
    .where(
      and(
        eq(accessGrant.organizationId, organizationId),
        eq(accessGrant.audience, 'workspaces'),
        eq(accessGrant.fromRequests, true),
        endsAt === undefined
          ? or(isNull(accessGrant.endsAt), gt(accessGrant.endsAt, new Date()))
          : endsAt === null
            ? isNull(accessGrant.endsAt)
            : eq(accessGrant.endsAt, endsAt),
        appliesExactlyIn(executor, workspaceId)
      )
    )
    .orderBy(asc(accessGrant.createdAt), asc(accessGrant.id))
  return firstWithRoom(executor, candidates, fits)
}

/** Adds items to a grant approvals reuse; ones it already holds are left as they are. */
export async function addApprovedAccessGrantItems(
  tx: DbOrTx,
  organizationId: string,
  grantId: string,
  actor: AccessGrantActor,
  items: readonly AccessGrantItemWrite[],
  now: Date = new Date()
): Promise<void> {
  await requireGrantForUpdate(tx, organizationId, grantId)
  if (items.length === 0) return
  await tx
    .insert(accessGrantItem)
    .values(
      items.map((item) => ({
        id: generateId(),
        grantId,
        targetKey: item.key,
        includedForKey: item.includedForKey,
        parentKeys: item.parentKeys,
        createdAt: now,
      }))
    )
    .onConflictDoNothing({ target: [accessGrantItem.grantId, accessGrantItem.targetKey] })
  await touchAccessGrants(tx, [grantId], now)
  await emitOrganizationWebhookEventTx(tx, {
    organizationId,
    type: 'access_grant.updated',
    data: { accessGrantId: grantId, changedBy: webhookActor(actor) },
  })
}
