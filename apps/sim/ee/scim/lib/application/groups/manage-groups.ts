import { AuditAction, type AuditChange, auditChanges, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { scimConnection, scimGroup } from '@sim/db/schema'
import { and, eq, ne } from 'drizzle-orm'
import type { ScimPatchOperation } from '@/lib/api/contracts/scim'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import type { StoppedRun } from '@/lib/mothership/async-runs/repository'
import { deliverRunStops } from '@/lib/mothership/request/application/stop-delivery'
import {
  defineAuthorizedScimUseCase,
  type ScimUseCaseArgs,
  type ScimUseCaseContext,
} from '@/ee/scim/lib/application/authorized-scim-use-case'
import { scimOperations } from '@/ee/scim/lib/application/operations'
import { scimTransaction } from '@/ee/scim/lib/db'
import { deferUsersProjectionTx, projectDeferredUsersNow } from '@/ee/scim/lib/projection/deferred'
import {
  PROJECTION_BATCH_SIZE,
  reconcileUsersProjection,
} from '@/ee/scim/lib/projection/reconcile-user'
import type { CanonicalScimGroup } from '@/ee/scim/lib/protocol/canonical'
import { SCIM_MAX_GROUP_MEMBERS } from '@/ee/scim/lib/protocol/constants'
import { invalidValue, notFound, ScimError, uniqueness } from '@/ee/scim/lib/protocol/errors'
import { parseGroupFilter } from '@/ee/scim/lib/protocol/filter'
import { parseGroupPatch } from '@/ee/scim/lib/protocol/group-patch'
import {
  projectionWants,
  projectResource,
  resolvePage,
  type ScimAttributeProjection,
  type ScimGroupResource,
  toGroupResource,
} from '@/ee/scim/lib/protocol/resources'
import {
  addGroupMembers,
  countGroupMembers,
  deleteScimGroupRow,
  filterOwnedUsers,
  findScimGroupById,
  groupHasMappings,
  insertScimGroup,
  loadGroupMemberIds,
  loadGroupMembers,
  loadGroupMembersForGroups,
  pageScimGroups,
  removeGroupMembers,
  touchScimGroup,
  updateScimGroup,
} from '@/ee/scim/lib/repository/groups'

/** Reads and writes of the Group resource, and the projection each change triggers. */

/**
 * Every group write runs in one transaction under the organization lock, which
 * heads the documented lock order, so two full-membership PATCHes cannot both
 * compute from the same stale membership and keep members from both. The runs
 * its projection stopped are delivered once that transaction commits, and the
 * projection it deferred (see {@link projectGroupWrite}) runs after that.
 *
 * The lock is held for the whole transaction, so it is kept short: membership
 * changes are set-based, a group mapped to nothing projects nobody, and a
 * mapped group projects at most one batch before it commits.
 */
async function withGroupWrite<T extends GroupWriteProjection>(
  context: ScimUseCaseContext,
  work: (tx: DbTransaction) => Promise<T>
): Promise<Omit<T, keyof GroupWriteProjection>> {
  const { stoppedRuns, deferredProjection, ...result } = await scimTransaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, context.organizationId)
    const [connection] = await tx
      .select({ status: scimConnection.status })
      .from(scimConnection)
      .where(
        and(
          eq(scimConnection.id, context.connection.id),
          eq(scimConnection.organizationId, context.organizationId)
        )
      )
      .limit(1)
    if (!connection || connection.status !== 'active') {
      throw new ScimError(401, undefined, 'Invalid SCIM token', {
        'WWW-Authenticate': 'Bearer realm="SCIM"',
      })
    }
    return work(tx)
  })
  deliverRunStops(stoppedRuns)
  if (deferredProjection) await projectDeferredUsersNow(deferredProjection)
  return result
}

interface GroupWriteProjection {
  stoppedRuns: StoppedRun[]
  /** The outbox event holding the users left to project after commit, if any. */
  deferredProjection: string | null
}

const NO_PROJECTION: GroupWriteProjection = { stoppedRuns: [], deferredProjection: null }

/**
 * Projects the people a group write moved, or whose access its mapping change moved.
 *
 * The contract: the first {@link PROJECTION_BATCH_SIZE} of them get or lose their workspace and
 * role grants in the write's own commit, so all of that commits with the membership change or not
 * at all. Everyone else is projected after commit, a batch per transaction, by
 * {@link projectDeferredUsersNow} and then the outbox worker; each batch commits on its own, so a
 * batch that fails leaves the membership and every earlier batch committed, and is retried.
 * Projection reads committed state under the lock, so a retry, a later write, or the scheduled
 * pass all converge on the same access. Projection that may only withdraw (the mode is read under
 * the lock, as entitlement can lapse after the request was authenticated) grants nothing.
 *
 * Everyone who may lose access goes first. A write that ends access for at most one batch of
 * people, the everyday case of someone leaving a group, ends it in its own commit. Only a write
 * that ends it for more (a group deleted or unmapped, or emptied by a full replace) leaves the
 * rest holding workspace or role access after commit, each until their batch commits, in
 * losers-first order. Anyone gaining a workspace or role just has none yet until their batch.
 */
async function projectGroupWrite(
  tx: DbTransaction,
  context: ScimUseCaseContext,
  people: { mayLose: Iterable<string>; mayGain: Iterable<string> }
): Promise<GroupWriteProjection> {
  const losing = [...new Set(people.mayLose)].sort()
  const ordered = [...new Set([...losing, ...[...people.mayGain].sort()])]
  if (ordered.length === 0) return NO_PROJECTION
  const target = { connectionId: context.connection.id, organizationId: context.organizationId }
  const firstBatch = ordered.slice(0, PROJECTION_BATCH_SIZE)
  const projection = await reconcileUsersProjection(tx, {
    ...target,
    scimUserIds: firstBatch,
  })
  const deferred = ordered.slice(PROJECTION_BATCH_SIZE)
  return {
    stoppedRuns: projection.stoppedRuns,
    deferredProjection:
      deferred.length > 0
        ? await deferUsersProjectionTx(tx, {
            ...target,
            scimUserIds: deferred,
            losing: Math.max(0, losing.length - PROJECTION_BATCH_SIZE),
          })
        : null,
  }
}

async function assertDisplayNameAvailable(
  tx: DbOrTx,
  params: { connectionId: string; displayName: string; exceptGroupId?: string }
): Promise<void> {
  const [clash] = await tx
    .select({ id: scimGroup.id })
    .from(scimGroup)
    .where(
      and(
        eq(scimGroup.connectionId, params.connectionId),
        eq(scimGroup.displayNameKey, params.displayName.toLowerCase()),
        ...(params.exceptGroupId ? [ne(scimGroup.id, params.exceptGroupId)] : [])
      )
    )
    .limit(1)
  if (clash)
    throw uniqueness(`A group named ${params.displayName} already exists in this directory`)
}

async function assertMemberCount(tx: DbOrTx, groupId: string): Promise<void> {
  const total = await countGroupMembers(tx, groupId)
  if (total > SCIM_MAX_GROUP_MEMBERS) {
    throw invalidValue(`A Group cannot carry more than ${SCIM_MAX_GROUP_MEMBERS} members`)
  }
}

export interface ListScimGroupsInput {
  filter?: string | undefined
  startIndex?: number | undefined
  count?: number | undefined
  projection: ScimAttributeProjection
}

export const listScimGroups = defineAuthorizedScimUseCase({
  operation: scimOperations.listGroups,
  async execute({ input, context }: ScimUseCaseArgs<ListScimGroupsInput>) {
    const page = resolvePage({ startIndex: input.startIndex, count: input.count })
    const filters = input.filter ? parseGroupFilter(input.filter) : []
    const { records, totalResults } = await pageScimGroups(db, {
      connectionId: context.connection.id,
      filters,
      offset: page.offset,
      limit: page.count,
    })

    // Entra lists groups with `excludedAttributes=members` every cycle; honoring it skips the
    // membership query instead of loading thousands of rows only to drop them.
    const wantsMembers = projectionWants(input.projection, 'members')
    const membersByGroup = wantsMembers
      ? await loadGroupMembersForGroups(
          db,
          records.map((record) => record.id)
        )
      : null
    const resources: ScimGroupResource[] = records.map((record) =>
      projectResource(
        toGroupResource(
          {
            ...record,
            ...(membersByGroup ? { members: membersByGroup.get(record.id) ?? [] } : {}),
          },
          context.baseUrl
        ),
        input.projection
      )
    )

    return { resources, totalResults, startIndex: page.startIndex }
  },
})

export interface GetScimGroupInput {
  groupId: string
  projection: ScimAttributeProjection
}

export const getScimGroup = defineAuthorizedScimUseCase({
  operation: scimOperations.readGroup,
  async execute({ input, context }: ScimUseCaseArgs<GetScimGroupInput>) {
    const record = await findScimGroupById(db, context.connection.id, input.groupId)
    if (!record) throw notFound('SCIM Group not found')
    // Okta requires the member list on a bare read.
    const members = projectionWants(input.projection, 'members')
      ? await loadGroupMembers(db, record.id)
      : undefined
    return projectResource(
      toGroupResource({ ...record, ...(members ? { members } : {}) }, context.baseUrl),
      input.projection
    )
  },
})

export interface CreateScimGroupInput {
  group: CanonicalScimGroup
}

export interface ScimGroupWriteResult {
  groupId: string
  displayName: string
  resource: ScimGroupResource
  addedUserIds: string[]
  removedUserIds: string[]
  /** What changed of the group's name and external id. */
  changes: AuditChange[]
}

/** The people a group write moved, as its audit entry names them. */
function auditedMembers(result: { addedUserIds: string[]; removedUserIds: string[] }) {
  return {
    membersChanged: new Set([...result.addedUserIds, ...result.removedUserIds]).size,
    scimUserIdsAdded: result.addedUserIds,
    scimUserIdsRemoved: result.removedUserIds,
  }
}

export const createScimGroup = defineAuthorizedScimUseCase({
  operation: scimOperations.writeGroup,
  async execute({
    input,
    context,
  }: ScimUseCaseArgs<CreateScimGroupInput>): Promise<ScimGroupWriteResult> {
    const { group } = input
    return withGroupWrite(context, async (tx) => {
      await assertDisplayNameAvailable(tx, {
        connectionId: context.connection.id,
        displayName: group.displayName,
      })
      const memberIds = await filterOwnedUsers(tx, context.connection.id, group.memberIds)

      const created = await insertScimGroup(tx, {
        connectionId: context.connection.id,
        displayName: group.displayName,
        externalId: group.externalId,
      })
      await addGroupMembers(tx, { groupId: created.id, scimUserIds: memberIds })
      await assertMemberCount(tx, created.id)

      const members = await loadGroupMembers(tx, created.id)
      return {
        groupId: created.id,
        displayName: created.displayName,
        resource: toGroupResource({ ...created, members }, context.baseUrl),
        addedUserIds: memberIds,
        removedUserIds: [],
        changes: [],
        // A new group has no mappings yet, so its members gain nothing from it.
        ...NO_PROJECTION,
      }
    })
  },
  projectAudit: ({ result }) => ({
    action: AuditAction.SCIM_GROUP_CREATED,
    resourceType: AuditResourceType.SCIM_GROUP,
    resourceId: result.groupId,
    resourceName: result.displayName,
    metadata: { memberCount: result.addedUserIds.length, scimUserIdsAdded: result.addedUserIds },
  }),
})

export interface ReplaceScimGroupInput {
  groupId: string
  group: CanonicalScimGroup
}

export const replaceScimGroup = defineAuthorizedScimUseCase({
  operation: scimOperations.writeGroup,
  async execute({
    input,
    context,
  }: ScimUseCaseArgs<ReplaceScimGroupInput>): Promise<ScimGroupWriteResult> {
    return withGroupWrite(context, async (tx) => {
      const current = await findScimGroupById(tx, context.connection.id, input.groupId)
      if (!current) throw notFound('SCIM Group not found')

      await assertDisplayNameAvailable(tx, {
        connectionId: context.connection.id,
        displayName: input.group.displayName,
        exceptGroupId: current.id,
      })
      const memberIds = await filterOwnedUsers(tx, context.connection.id, input.group.memberIds)

      const before = await loadGroupMemberIds(tx, current.id)
      const desired = new Set(memberIds)

      const renamed = input.group.displayName !== current.displayName
      if (renamed || (input.group.externalId ?? null) !== current.externalId) {
        await updateScimGroup(tx, {
          groupId: current.id,
          displayName: input.group.displayName,
          externalId: input.group.externalId ?? null,
        })
      }
      const removed = await removeGroupMembers(tx, {
        groupId: current.id,
        scimUserIds: before.filter((scimUserId) => !desired.has(scimUserId)),
      })
      const present = new Set(before)
      const added = await addGroupMembers(tx, {
        groupId: current.id,
        scimUserIds: memberIds.filter((scimUserId) => !present.has(scimUserId)),
      })
      await assertMemberCount(tx, current.id)
      if (removed.length > 0 || added.length > 0) await touchScimGroup(tx, current.id)

      const projection = (await groupHasMappings(tx, current.id))
        ? await projectGroupWrite(tx, context, { mayLose: removed, mayGain: added })
        : NO_PROJECTION

      const refreshed = await findScimGroupById(tx, context.connection.id, current.id)
      if (!refreshed) throw new ScimError(500, undefined, 'The group could not be read back')
      const members = await loadGroupMembers(tx, current.id)
      return {
        groupId: current.id,
        displayName: refreshed.displayName,
        resource: toGroupResource({ ...refreshed, members }, context.baseUrl),
        addedUserIds: added,
        removedUserIds: removed,
        changes: auditChanges(
          { displayName: current.displayName, externalId: current.externalId },
          { displayName: refreshed.displayName, externalId: refreshed.externalId }
        ),
        ...projection,
      }
    })
  },
  /** Okta re-sends the whole group each cycle; an unchanged one records nothing. */
  projectAudit: ({ result }) =>
    result.addedUserIds.length === 0 &&
    result.removedUserIds.length === 0 &&
    result.changes.length === 0
      ? undefined
      : {
          action: AuditAction.SCIM_GROUP_UPDATED,
          resourceType: AuditResourceType.SCIM_GROUP,
          resourceId: result.groupId,
          resourceName: result.displayName,
          metadata: { ...auditedMembers(result), changes: result.changes },
        },
})

export interface PatchScimGroupInput {
  groupId: string
  operations: readonly ScimPatchOperation[]
}

export interface PatchScimGroupResult {
  groupId: string
  displayName: string
  addedUserIds: string[]
  removedUserIds: string[]
  /** What changed of the group's name and external id. */
  changes: AuditChange[]
}

export const patchScimGroup = defineAuthorizedScimUseCase({
  operation: scimOperations.writeGroup,
  async execute({
    input,
    context,
  }: ScimUseCaseArgs<PatchScimGroupInput>): Promise<PatchScimGroupResult> {
    const patch = parseGroupPatch(input.operations)

    return withGroupWrite(context, async (tx) => {
      const current = await findScimGroupById(tx, context.connection.id, input.groupId)
      if (!current) throw notFound('SCIM Group not found')

      const touched = new Set<string>()
      const addedIds = new Set<string>()
      const mayLose = new Set<string>()
      let changes: AuditChange[] = []

      const applyAdds = async (ids: string[]) => {
        const owned = await filterOwnedUsers(tx, context.connection.id, ids)
        const added = await addGroupMembers(tx, { groupId: current.id, scimUserIds: owned })
        for (const scimUserId of added) {
          touched.add(scimUserId)
          addedIds.add(scimUserId)
        }
      }
      const applyRemoves = async (ids: string[]) => {
        const removed = await removeGroupMembers(tx, { groupId: current.id, scimUserIds: ids })
        for (const scimUserId of removed) {
          touched.add(scimUserId)
          mayLose.add(scimUserId)
        }
      }

      if (patch.kind === 'incremental') {
        await applyAdds(patch.add)
        await applyRemoves(patch.remove)
      } else {
        const renamed = patch.displayName !== undefined && patch.displayName !== current.displayName
        if (renamed && patch.displayName !== undefined) {
          await assertDisplayNameAvailable(tx, {
            connectionId: context.connection.id,
            displayName: patch.displayName,
            exceptGroupId: current.id,
          })
        }
        const externalIdChanged =
          patch.externalId !== undefined && patch.externalId !== current.externalId
        if (renamed || externalIdChanged) {
          await updateScimGroup(tx, {
            groupId: current.id,
            ...(renamed && patch.displayName !== undefined
              ? { displayName: patch.displayName }
              : {}),
            ...(externalIdChanged ? { externalId: patch.externalId } : {}),
          })
        }
        changes = auditChanges(
          { displayName: current.displayName, externalId: current.externalId },
          { displayName: patch.displayName, externalId: patch.externalId }
        )
        if (patch.members !== undefined) {
          const before = new Set(await loadGroupMemberIds(tx, current.id))
          const desired = new Set(patch.members)
          await applyRemoves([...before].filter((id) => !desired.has(id)))
          await applyAdds([...desired].filter((id) => !before.has(id)))
        }
        await applyAdds(patch.addMembers)
        await applyRemoves(patch.removeMembers)
      }

      await assertMemberCount(tx, current.id)
      if (touched.size > 0) await touchScimGroup(tx, current.id)

      const projection = (await groupHasMappings(tx, current.id))
        ? await projectGroupWrite(tx, context, { mayLose, mayGain: touched })
        : NO_PROJECTION

      return {
        groupId: current.id,
        displayName:
          patch.kind === 'full' ? (patch.displayName ?? current.displayName) : current.displayName,
        addedUserIds: [...addedIds],
        removedUserIds: [...mayLose],
        changes,
        ...projection,
      }
    })
  },
  /** A patch that moved nobody and renamed nothing records nothing. */
  projectAudit: ({ result }) =>
    result.addedUserIds.length === 0 &&
    result.removedUserIds.length === 0 &&
    result.changes.length === 0
      ? undefined
      : {
          action: AuditAction.SCIM_GROUP_MEMBERSHIP_CHANGED,
          resourceType: AuditResourceType.SCIM_GROUP,
          resourceId: result.groupId,
          resourceName: result.displayName,
          metadata: { ...auditedMembers(result), changes: result.changes },
        },
})

export interface DeleteScimGroupInput {
  groupId: string
}

export const deleteScimGroup = defineAuthorizedScimUseCase({
  operation: scimOperations.deleteGroup,
  async execute({ input, context }: ScimUseCaseArgs<DeleteScimGroupInput>) {
    return withGroupWrite(context, async (tx) => {
      const current = await findScimGroupById(tx, context.connection.id, input.groupId)
      if (!current) throw notFound('SCIM Group not found')

      // Read before the delete cascades the member and mapping rows away.
      const memberIds = await loadGroupMemberIds(tx, current.id)
      const mapped = await groupHasMappings(tx, current.id)
      await deleteScimGroupRow(tx, current.id)
      const projection = mapped
        ? await projectGroupWrite(tx, context, { mayLose: memberIds, mayGain: [] })
        : NO_PROJECTION
      return {
        groupId: current.id,
        displayName: current.displayName,
        memberIds,
        ...projection,
      }
    })
  },
  projectAudit: ({ result }) => ({
    action: AuditAction.SCIM_GROUP_DELETED,
    resourceType: AuditResourceType.SCIM_GROUP,
    resourceId: result.groupId,
    resourceName: result.displayName,
    metadata: { memberCount: result.memberIds.length, scimUserIdsRemoved: result.memberIds },
  }),
})
