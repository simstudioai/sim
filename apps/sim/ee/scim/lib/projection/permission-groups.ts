import {
  permissionGroup,
  permissionGroupMember,
  permissionGroupWorkspace,
  scimConnection,
  scimGroupMapping,
  scimGroupMember,
  scimProjectionGrant,
  scimUser,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { chunkArray } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import {
  findAllMembersWorkspaceConflict,
  findScopeConflicts,
} from '@/lib/permission-groups/application/group-membership'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'
import {
  type ProjectionGrant,
  planGrantChanges,
  resolveDesiredGrants,
} from '@/ee/scim/lib/projection/grants'

const logger = createLogger('ScimPermissionGroupProjection')

/** Ids bound per statement, well within PostgreSQL's limit on parameters. */
const CHUNK = 5_000

export interface PermissionGroupChanges {
  added: ProjectionGrant[]
  removed: ProjectionGrant[]
}

interface Subject {
  scimUserId: string
  userId: string
}

interface GroupState {
  isDefault: boolean
  membershipMode: string
  workspaceIds: string[]
  members: Set<string>
}

/**
 * Brings the permission-group memberships of many directory users in line with their groups'
 * mappings, set-based: a fixed number of statements whatever the number of people, so a group
 * write can make everyone it moved governed by their new policy, or no longer governed by their
 * old one, in its own short commit.
 *
 * This is the only implementation of the directory's permission-group rules; the per-user
 * projection runs it for one person. Per person it plans exactly as the rest of projection does
 * (`planGrantChanges`), and then:
 *
 * - A withdrawal of access the person held before any mapping covered it (`adopted`) only forgets
 *   the record, unless the organization made the directory authoritative.
 * - A withdrawal from a group that no longer exists, or that the person already left, forgets it.
 * - A withdrawal that would leave a non-default `inherit` group empty, while another all-members
 *   group already governs one of its workspaces, keeps the last person in place and on record,
 *   for a later pass or an administrator. People are removed in directory-id order and the last
 *   one in that order stays; someone the same pass adds to that group is not counted, so the last
 *   leaver stays even then.
 * - A grant to a group that no longer exists, or that would leave the person governed by two
 *   groups on one workspace, is skipped and logged, never recorded.
 * - A grant the person already holds by hand is recorded as `adopted`; one it creates, as
 *   `directory`.
 *
 * All withdrawals come before any grant, so a move between groups frees its workspace slot. A
 * person's grants are made in their desired order, one round at a time, so a person granted two
 * groups that overlap gets the first and is refused the second, as before.
 *
 * Two modes narrow it. `withdrawScimUserIds` limits withdrawals to those people, for a caller
 * that ends the rest of a group's access later: a person keeps their old policy for as long as
 * they keep the access it governs. `withdrawOnly` changes nothing at all: lifting a policy is a
 * loosening, not a withdrawal, so a directory that can no longer grant leaves policies in place.
 * Someone it moved from a looser policy to a stricter one therefore keeps the looser one while
 * their access lasts; a switched-off directory no longer decides policy, so that is accepted.
 *
 * The caller holds the organization lock. The permission-group lock is the leaf, taken before
 * anything is read once there is any mapped or recorded group to look at, and no advisory lock may
 * follow it in the caller's transaction.
 */
export async function projectPermissionGroupsTx(
  tx: DbTransaction,
  params: {
    connectionId: string
    organizationId: string
    scimUserIds: string[]
    withdrawOnly?: boolean
    withdrawScimUserIds?: string[]
  }
): Promise<PermissionGroupChanges> {
  const changes: PermissionGroupChanges = { added: [], removed: [] }
  const ids = [...new Set(params.scimUserIds)].sort()
  if (ids.length === 0 || params.withdrawOnly) return changes

  const [connection] = await tx
    .select({ settings: scimConnection.settings })
    .from(scimConnection)
    .where(
      and(
        eq(scimConnection.id, params.connectionId),
        eq(scimConnection.organizationId, params.organizationId)
      )
    )
    .limit(1)
  if (!connection) return changes
  const lockManualMembership = connection.settings.lockManualMembership === true

  const subjects: Subject[] = []
  const desiredBy = new Map<string, ProjectionGrant[]>()
  const currentBy = new Map<string, ProjectionGrant[]>()
  for (const chunk of chunkArray(ids, CHUNK)) {
    subjects.push(
      ...(await tx
        .select({ scimUserId: scimUser.id, userId: scimUser.userId })
        .from(scimUser)
        .where(and(eq(scimUser.connectionId, params.connectionId), inArray(scimUser.id, chunk))))
    )
    const mappings = await tx
      .select({
        scimUserId: scimGroupMember.scimUserId,
        permissionGroupId: scimGroupMapping.permissionGroupId,
      })
      .from(scimGroupMember)
      .innerJoin(scimGroupMapping, eq(scimGroupMapping.groupId, scimGroupMember.groupId))
      .where(
        and(
          inArray(scimGroupMember.scimUserId, chunk),
          eq(scimGroupMapping.targetKind, 'permission_group')
        )
      )
      .orderBy(asc(scimGroupMapping.createdAt), asc(scimGroupMapping.id))
    const rowsBy = new Map<string, Parameters<typeof resolveDesiredGrants>[0][number][]>()
    for (const row of mappings) {
      const rows = rowsBy.get(row.scimUserId) ?? []
      rows.push({
        targetKind: 'permission_group',
        permissionGroupId: row.permissionGroupId,
        workspaceId: null,
        permissionType: null,
        role: null,
      })
      rowsBy.set(row.scimUserId, rows)
    }
    for (const [scimUserId, rows] of rowsBy) desiredBy.set(scimUserId, resolveDesiredGrants(rows))
    const recorded = await tx
      .select({
        scimUserId: scimProjectionGrant.scimUserId,
        targetId: scimProjectionGrant.targetId,
        origin: scimProjectionGrant.origin,
        baselinePermission: scimProjectionGrant.baselinePermission,
      })
      .from(scimProjectionGrant)
      .where(
        and(
          inArray(scimProjectionGrant.scimUserId, chunk),
          eq(scimProjectionGrant.targetKind, 'permission_group')
        )
      )
    for (const row of recorded) {
      const grants = currentBy.get(row.scimUserId) ?? []
      grants.push({
        targetKind: 'permission_group',
        targetId: row.targetId,
        origin: row.origin as ProjectionGrant['origin'],
        baselinePermission: row.baselinePermission ?? null,
      })
      currentBy.set(row.scimUserId, grants)
    }
  }
  subjects.sort((left, right) => (left.scimUserId < right.scimUserId ? -1 : 1))

  const groupIds = new Set<string>()
  for (const grants of [...desiredBy.values(), ...currentBy.values()]) {
    for (const grant of grants) groupIds.add(grant.targetId)
  }
  if (groupIds.size === 0) return changes
  await acquirePermissionGroupOrgLock(tx, params.organizationId, {
    lockTimeoutAlreadyBounded: true,
  })
  const groups = await loadGroups(tx, params.organizationId, [...groupIds], subjects)
  const mayWithdraw = params.withdrawScimUserIds
    ? new Set(params.withdrawScimUserIds)
    : new Set(ids)

  const plans = subjects.map((subject) => {
    const desired = desiredBy.get(subject.scimUserId) ?? []
    const actual = desired
      .filter((grant) => groups.get(grant.targetId)?.members.has(subject.userId))
      .map((grant) => ({ targetKind: 'permission_group' as const, targetId: grant.targetId }))
    const plan = planGrantChanges(desired, currentBy.get(subject.scimUserId) ?? [], actual)
    return {
      subject,
      plan: mayWithdraw.has(subject.scimUserId) ? plan : { ...plan, withdraw: [] },
    }
  })

  await withdraw(tx, params, { plans, groups, lockManualMembership, changes })
  await grant(tx, params, { plans, groups, changes })
  return changes
}

/** The groups involved, with their scope and current members among `subjects`. */
async function loadGroups(
  tx: DbOrTx,
  organizationId: string,
  groupIds: string[],
  subjects: Subject[]
): Promise<Map<string, GroupState>> {
  const rows = await tx
    .select({
      id: permissionGroup.id,
      isDefault: permissionGroup.isDefault,
      membershipMode: permissionGroup.membershipMode,
    })
    .from(permissionGroup)
    .where(
      and(inArray(permissionGroup.id, groupIds), eq(permissionGroup.organizationId, organizationId))
    )
  const groups = new Map<string, GroupState>(
    rows.map((row) => [
      row.id,
      {
        isDefault: row.isDefault,
        membershipMode: row.membershipMode,
        workspaceIds: [],
        members: new Set(),
      },
    ])
  )
  if (groups.size === 0) return groups
  const scopes = await tx
    .select({
      groupId: permissionGroupWorkspace.permissionGroupId,
      workspaceId: permissionGroupWorkspace.workspaceId,
    })
    .from(permissionGroupWorkspace)
    .where(inArray(permissionGroupWorkspace.permissionGroupId, [...groups.keys()]))
  for (const scope of scopes) groups.get(scope.groupId)?.workspaceIds.push(scope.workspaceId)
  for (const chunk of chunkArray(
    subjects.map((subject) => subject.userId),
    CHUNK
  )) {
    const members = await tx
      .select({
        groupId: permissionGroupMember.permissionGroupId,
        userId: permissionGroupMember.userId,
      })
      .from(permissionGroupMember)
      .where(
        and(
          eq(permissionGroupMember.organizationId, organizationId),
          inArray(permissionGroupMember.permissionGroupId, [...groups.keys()]),
          inArray(permissionGroupMember.userId, chunk)
        )
      )
    for (const row of members) groups.get(row.groupId)?.members.add(row.userId)
  }
  return groups
}

type Plans = { subject: Subject; plan: ReturnType<typeof planGrantChanges> }[]

async function withdraw(
  tx: DbTransaction,
  params: { connectionId: string; organizationId: string },
  state: {
    plans: Plans
    groups: Map<string, GroupState>
    lockManualMembership: boolean
    changes: PermissionGroupChanges
  }
): Promise<void> {
  const forgotten: { subject: Subject; grant: ProjectionGrant }[] = []
  const leaving = new Map<string, { subject: Subject; grant: ProjectionGrant }[]>()
  for (const { subject, plan } of state.plans) {
    for (const grant of plan.withdraw) {
      const group = state.groups.get(grant.targetId)
      const handsOff = grant.origin === 'adopted' && !state.lockManualMembership
      if (handsOff || !group || !group.members.has(subject.userId)) {
        forgotten.push({ subject, grant })
        continue
      }
      const list = leaving.get(grant.targetId) ?? []
      list.push({ subject, grant })
      leaving.set(grant.targetId, list)
    }
  }

  for (const [groupId, people] of leaving) {
    const group = state.groups.get(groupId)
    if (!group) continue
    let removable = people
    if (!group.isDefault && group.membershipMode === 'inherit') {
      const [{ value: total } = { value: 0 }] = await tx
        .select({ value: sql<number>`count(*)::int` })
        .from(permissionGroupMember)
        .where(eq(permissionGroupMember.permissionGroupId, groupId))
      if (total - people.length < 1) {
        const conflict = await findAllMembersWorkspaceConflict(
          {
            organizationId: params.organizationId,
            excludeGroupId: groupId,
            workspaceIds: group.workspaceIds,
          },
          tx
        )
        if (conflict) {
          const kept = people[people.length - 1]
          logger.warn('Left a directory-managed permission group membership in place', {
            groupId,
            userId: kept.subject.userId,
            conflict:
              'Removing the last member would make this group govern every member of its workspaces, and another group already does',
          })
          removable = people.slice(0, -1)
        }
      }
    }
    for (const chunk of chunkArray(removable, CHUNK)) {
      await tx.delete(permissionGroupMember).where(
        and(
          eq(permissionGroupMember.permissionGroupId, groupId),
          inArray(
            permissionGroupMember.userId,
            chunk.map((person) => person.subject.userId)
          )
        )
      )
    }
    for (const person of removable) group.members.delete(person.subject.userId)
    forgotten.push(...removable)
  }

  for (const chunk of chunkArray(forgotten, CHUNK)) {
    await tx.delete(scimProjectionGrant).where(
      and(
        eq(scimProjectionGrant.targetKind, 'permission_group'),
        sql`(${scimProjectionGrant.scimUserId}, ${scimProjectionGrant.targetId}) in (${sql.join(
          chunk.map(({ subject, grant }) => sql`(${subject.scimUserId}, ${grant.targetId})`),
          sql`, `
        )})`
      )
    )
  }
  state.changes.removed.push(...forgotten.map(({ grant }) => grant))
}

async function grant(
  tx: DbTransaction,
  params: { connectionId: string; organizationId: string },
  state: { plans: Plans; groups: Map<string, GroupState>; changes: PermissionGroupChanges }
): Promise<void> {
  const rounds = Math.max(0, ...state.plans.map(({ plan }) => plan.apply.length))
  for (let round = 0; round < rounds; round++) {
    const byGroup = new Map<
      string,
      { subject: Subject; application: Plans[number]['plan']['apply'][number] }[]
    >()
    for (const { subject, plan } of state.plans) {
      const application = plan.apply[round]
      if (!application) continue
      const list = byGroup.get(application.grant.targetId) ?? []
      list.push({ subject, application })
      byGroup.set(application.grant.targetId, list)
    }

    for (const [groupId, people] of byGroup) {
      const group = state.groups.get(groupId)
      if (!group) {
        logger.warn('Skipped a SCIM mapping whose permission group no longer exists', {
          connectionId: params.connectionId,
          groupId,
        })
        continue
      }
      const holding = people.filter((person) => group.members.has(person.subject.userId))
      const joining = people.filter((person) => !group.members.has(person.subject.userId))
      const conflicts = new Set(
        (
          await findScopeConflicts(
            {
              organizationId: params.organizationId,
              excludeGroupId: groupId,
              workspaceIds: group.workspaceIds,
              candidateUserIds: joining.map((person) => person.subject.userId),
            },
            tx
          )
        ).map((conflict) => conflict.userId)
      )
      const added = joining.filter((person) => !conflicts.has(person.subject.userId))
      if (conflicts.size > 0) {
        logger.warn('Skipped a SCIM mapping that conflicts with another permission group', {
          connectionId: params.connectionId,
          groupId,
          conflicts: conflicts.size,
        })
      }
      const assignedAt = new Date()
      for (const chunk of chunkArray(added, CHUNK)) {
        await tx.insert(permissionGroupMember).values(
          chunk.map((person) => ({
            id: generateId(),
            permissionGroupId: groupId,
            organizationId: params.organizationId,
            userId: person.subject.userId,
            assignedBy: null,
            assignedAt,
          }))
        )
      }
      for (const person of added) group.members.add(person.subject.userId)

      await recordGrants(tx, params.connectionId, groupId, added, 'directory')
      await recordGrants(tx, params.connectionId, groupId, holding, 'adopted')
      state.changes.added.push(...added.map((person) => person.application.grant))
    }
  }
}

/**
 * Records satisfied mappings, so the next pass plans nothing for them. A grant the directory
 * made becomes `directory`; one the person already held keeps whatever origin it had, or is
 * recorded as `adopted` when new.
 */
async function recordGrants(
  tx: DbTransaction,
  connectionId: string,
  groupId: string,
  people: { subject: Subject; application: Plans[number]['plan']['apply'][number] }[],
  origin: 'directory' | 'adopted'
): Promise<void> {
  const now = new Date()
  for (const chunk of chunkArray(people, CHUNK)) {
    if (chunk.length === 0) continue
    await tx
      .insert(scimProjectionGrant)
      .values(
        chunk.map(({ subject, application }) => ({
          id: generateId(),
          connectionId,
          scimUserId: subject.scimUserId,
          targetKind: 'permission_group',
          targetId: groupId,
          permissionType: null,
          baselinePermission: application.previousGrant?.baselinePermission ?? null,
          origin,
          createdAt: now,
          updatedAt: now,
        }))
      )
      .onConflictDoUpdate({
        target: [
          scimProjectionGrant.scimUserId,
          scimProjectionGrant.targetKind,
          scimProjectionGrant.targetId,
        ],
        set: {
          permissionType: null,
          baselinePermission: sql`excluded.baseline_permission`,
          ...(origin === 'directory' ? { origin: 'directory' } : {}),
          updatedAt: now,
        },
      })
  }
}

/**
 * Of the permission groups `groupIds` a person's mappings ask for and they do not hold, those a
 * grant would refuse now: the group is gone, or it would govern them on a workspace another of
 * their groups already does. Lets the scheduled pass tell a refusal, which only an administrator
 * can resolve, from drift it should repair, without taking any lock.
 */
export async function refusedPolicyGrants(
  executor: DbOrTx,
  params: { organizationId: string; userId: string; groupIds: string[] }
): Promise<Set<string>> {
  const refused = new Set<string>()
  if (params.groupIds.length === 0) return refused
  const groups = await loadGroups(executor, params.organizationId, params.groupIds, [])
  for (const groupId of params.groupIds) {
    const group = groups.get(groupId)
    if (!group) {
      refused.add(groupId)
      continue
    }
    const conflicts = await findScopeConflicts(
      {
        organizationId: params.organizationId,
        excludeGroupId: groupId,
        workspaceIds: group.workspaceIds,
        candidateUserIds: [params.userId],
      },
      executor
    )
    if (conflicts.length > 0) refused.add(groupId)
  }
  return refused
}
