import { db } from '@sim/db'
import {
  member,
  permissionGroupMember,
  permissions,
  scimConnection,
  scimProjectionGrant,
  scimUser,
  workspace,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import type { PermissionType } from '@sim/platform-authz/workspace'
import { getErrorMessage, getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import {
  acquireOrganizationMutationLock,
  acquireOrganizationUserMutationLocks,
} from '@/lib/billing/organizations/membership'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { capLockTimeout } from '@/lib/db/advisory-locks'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import type { StoppedRun } from '@/lib/mothership/async-runs/repository'
import { deliverRunStops } from '@/lib/mothership/request/application/stop-delivery'
import { changeMemberRoleTx } from '@/lib/organizations/members/lifecycle'
import {
  grantWorkspaceAccessTx,
  lowerWorkspaceAccessTx,
  permissionRank,
  readWorkspacePermission,
  revokeWorkspaceAccessTx,
  stopRunsWithoutWorkspaceAccessTx,
} from '@/lib/workspaces/access/workspace-access'
import { isScimEntitledForOrganization } from '@/ee/scim/lib/entitlement'
import { currentGrants, loadMappingRows } from '@/ee/scim/lib/projection/directory-grants'
import {
  type ProjectionGrant,
  planGrantChanges,
  resolveDesiredGrants,
} from '@/ee/scim/lib/projection/grants'
import {
  projectPermissionGroupsTx,
  refusedPolicyGrants,
} from '@/ee/scim/lib/projection/permission-groups'

const logger = createLogger('ScimProjection')

/**
 * Turning directory group membership into Sim access.
 *
 * A SCIM group means nothing on its own; an administrator maps it to something
 * Sim understands. This module compares those desired grants with both their
 * recorded provenance and the user's actual access, repairing missing grants.
 * Provenance and saved manual workspace levels determine what can be withdrawn
 * without removing manual access when membership locking is off.
 */

export interface ProjectionDelta {
  added: ProjectionGrant[]
  removed: ProjectionGrant[]
  /** Workspace grants whose level changed in either direction. */
  raised: ProjectionGrant[]
  /**
   * Chat runs the withdrawals stopped in the caller's transaction. Whoever owns that transaction
   * delivers their Stop with `deliverRunStops` once it commits.
   */
  stoppedRuns: StoppedRun[]
  /**
   * Directory users whose workspace access a withdrawal had to leave in place, because ownership
   * could not be handed on. Their policies stay with them until that access goes.
   */
  accessKept: string[]
}

function emptyDelta(): ProjectionDelta {
  return { added: [], removed: [], raised: [], stoppedRuns: [], accessKept: [] }
}

type ProjectionChanges = Omit<ProjectionDelta, 'stoppedRuns'>

function addChanges(total: ProjectionChanges, changes: ProjectionChanges): void {
  total.added.push(...changes.added)
  total.removed.push(...changes.removed)
  total.raised.push(...changes.raised)
  total.accessKept.push(...changes.accessKept)
}

/**
 * What a projection may change. `withdraw-only` is for a directory that may no longer grant: a
 * connection an administrator switched off, or an organization whose entitlement lapsed. Its
 * withdrawals still land, so nobody it removed keeps access; nothing new is granted.
 */
export type ProjectionMode = 'full' | 'withdraw-only'

/**
 * What projection may do for a connection now: everything while it is active and its organization
 * entitled, otherwise only withdraw, so a directory that can no longer grant still takes back
 * what it removed.
 */
export async function projectionModeFor(
  connectionId: string,
  organizationId: string,
  executor: DbOrTx = db
): Promise<ProjectionMode> {
  const [connection] = await executor
    .select({ status: scimConnection.status })
    .from(scimConnection)
    .where(
      and(eq(scimConnection.id, connectionId), eq(scimConnection.organizationId, organizationId))
    )
    .limit(1)
  if (connection?.status !== 'active') return 'withdraw-only'
  return (await isScimEntitledForOrganization(organizationId, executor)) ? 'full' : 'withdraw-only'
}

/** Users per transaction when projecting outside a request's own transaction; the organization lock is held for the batch. */
export const PROJECTION_BATCH_SIZE = 25

/** Workspace and role grants; permission groups go through {@link projectPermissionGroupsTx}. */
function isAccessGrant(grant: ProjectionGrant): boolean {
  return grant.targetKind !== 'permission_group'
}

/** Reads access independently of provenance so a reconcile can repair real drift. */
async function actualGrants(
  tx: DbOrTx,
  params: { organizationId: string; userId: string; desired: ProjectionGrant[] }
): Promise<ProjectionGrant[]> {
  const workspaceIds = params.desired
    .filter((grant) => grant.targetKind === 'workspace')
    .map((grant) => grant.targetId)
  const groupIds = params.desired
    .filter((grant) => grant.targetKind === 'permission_group')
    .map((grant) => grant.targetId)
  const [workspaceRows, groupRows, memberRows] = await Promise.all([
    workspaceIds.length > 0
      ? tx
          .select({ id: permissions.entityId, permissionType: permissions.permissionType })
          .from(permissions)
          .where(
            and(
              eq(permissions.userId, params.userId),
              eq(permissions.entityType, 'workspace'),
              inArray(permissions.entityId, workspaceIds)
            )
          )
      : [],
    groupIds.length > 0
      ? tx
          .select({ id: permissionGroupMember.permissionGroupId })
          .from(permissionGroupMember)
          .where(
            and(
              eq(permissionGroupMember.organizationId, params.organizationId),
              eq(permissionGroupMember.userId, params.userId),
              inArray(permissionGroupMember.permissionGroupId, groupIds)
            )
          )
      : [],
    params.desired.some((grant) => grant.targetKind === 'org_role')
      ? tx
          .select({ role: member.role })
          .from(member)
          .where(
            and(eq(member.organizationId, params.organizationId), eq(member.userId, params.userId))
          )
          .limit(1)
      : [],
  ])
  return [
    ...workspaceRows.map((row) => ({
      targetKind: 'workspace' as const,
      targetId: row.id,
      permissionType: row.permissionType,
    })),
    ...groupRows.map((row) => ({ targetKind: 'permission_group' as const, targetId: row.id })),
    ...memberRows
      .filter((row) => row.role === 'admin')
      .map(() => ({ targetKind: 'org_role' as const, targetId: 'admin' })),
  ]
}

/**
 * What applying a grant did. `unchanged` means the person already held it by
 * some other route — a manual grant — and nothing was written.
 */
type GrantOutcome = 'applied' | 'unchanged' | 'skipped'

/**
 * Mapped workspaces that no longer belong to the organization the directory
 * serves. A workspace can be moved to another tenant after it was mapped; the
 * mapping row survives, and following it in either direction would reach into
 * that tenant — granting members access there, or deleting rows it now owns.
 */
async function findForeignWorkspaces(
  tx: DbOrTx,
  workspaceIds: string[],
  organizationId: string
): Promise<Set<string>> {
  if (workspaceIds.length === 0) return new Set()
  const rows = await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(and(inArray(workspace.id, workspaceIds), eq(workspace.organizationId, organizationId)))
  const owned = new Set(rows.map((row) => row.id))
  return new Set(workspaceIds.filter((id) => !owned.has(id)))
}

/** Applies one grant. `skipped` means the grant describes nothing this server can apply. */
async function applyGrant(
  tx: DbTransaction,
  params: {
    organizationId: string
    userId: string
    grant: ProjectionGrant
    previousGrant?: ProjectionGrant
    baselinePermission: PermissionType | null
    lockManualMembership: boolean
  }
): Promise<GrantOutcome> {
  const { grant } = params
  switch (grant.targetKind) {
    case 'workspace': {
      if (!grant.permissionType) return 'skipped'
      const minimum =
        !params.lockManualMembership &&
        params.baselinePermission &&
        permissionRank(params.baselinePermission) > permissionRank(grant.permissionType)
          ? params.baselinePermission
          : grant.permissionType
      if (
        params.previousGrant?.permissionType &&
        permissionRank(params.previousGrant.permissionType) > permissionRank(minimum)
      ) {
        const lowered = await lowerWorkspaceAccessTx(tx, {
          workspaceId: grant.targetId,
          userId: params.userId,
          from: params.previousGrant.permissionType,
          to: minimum,
        })
        if (lowered === 'lowered') return 'applied'
        /** The row is no longer at the level the directory set; ensure at least the desired level. */
      }
      const outcome = await grantWorkspaceAccessTx(tx, {
        workspaceId: grant.targetId,
        userId: params.userId,
        permission: minimum,
      })
      return outcome === 'unchanged' ? 'unchanged' : 'applied'
    }
    case 'org_role': {
      if (grant.targetId !== 'admin') return 'skipped'
      return setOrganizationRole(tx, params.organizationId, params.userId, 'admin')
    }
    case 'permission_group':
      throw new Error('Permission groups are projected by projectPermissionGroupsTx')
  }
}

/**
 * Sets a member's organization role on the directory's behalf.
 *
 * The owner is out of the directory's reach: ownership carries billing and the
 * last-owner guarantee, and a group that happens to contain the owner must not
 * fail every sync over it. Returns `skipped` and records no grant, so the mapping
 * is simply inert for that one person.
 */
async function setOrganizationRole(
  tx: DbTransaction,
  organizationId: string,
  userId: string,
  role: 'admin' | 'member'
): Promise<GrantOutcome> {
  try {
    const change = await changeMemberRoleTx(tx, {
      organizationId,
      userId,
      role,
      deferRunStops: true,
    })
    return change.changed ? 'applied' : 'unchanged'
  } catch (error) {
    if (error instanceof OrchestrationError && error.code === 'conflict') {
      logger.warn('Skipped an organization role mapping for the owner', { organizationId, userId })
      return 'skipped'
    }
    if (error instanceof OrchestrationError && error.code === 'not_found') {
      logger.warn('Skipped an organization role mapping for a user who is no longer a member', {
        organizationId,
        userId,
      })
      return 'skipped'
    }
    throw error
  }
}

/**
 * Withdraws one grant, returning the workspaces where it may have ended the
 * user's access. Returns null when the grant must stay in place — the access
 * could not be handed on — so the provenance row survives and the next pass
 * retries instead of forgetting.
 *
 * Adopted access — held by hand before any mapping covered it — is the person's
 * own, so the directory only forgets its record of it, unless the organization
 * has made the directory the source of truth.
 */
async function withdrawGrant(
  tx: DbTransaction,
  params: {
    organizationId: string
    userId: string
    grant: ProjectionGrant
    lockManualMembership: boolean
    foreignWorkspaceIds: Set<string>
  }
): Promise<string[] | null> {
  const { grant } = params
  if (grant.origin === 'adopted' && !params.lockManualMembership) return []
  switch (grant.targetKind) {
    case 'workspace': {
      /** The workspace belongs to another tenant now; its access is theirs to manage. Forget the grant. */
      if (params.foreignWorkspaceIds.has(grant.targetId)) return []
      /**
       * A grant raised by hand above what the directory set is left alone. The
       * directory said "at least write"; someone deliberately made it admin, and
       * removing the group should not silently undo that decision. When the
       * organization has made the directory the source of truth, it does.
       */
      const current = await readWorkspacePermission(tx, {
        workspaceId: grant.targetId,
        userId: params.userId,
      })
      if (!current) return []
      if (
        !params.lockManualMembership &&
        grant.permissionType &&
        permissionRank(current) > permissionRank(grant.permissionType)
      ) {
        return []
      }
      if (!params.lockManualMembership && grant.baselinePermission) {
        if (permissionRank(current) > permissionRank(grant.baselinePermission)) {
          await lowerWorkspaceAccessTx(tx, {
            workspaceId: grant.targetId,
            userId: params.userId,
            from: current,
            to: grant.baselinePermission,
          })
        }
        return []
      }
      const outcome = await revokeWorkspaceAccessTx(tx, {
        workspaceId: grant.targetId,
        userId: params.userId,
        deferRunStops: true,
      })
      if (!outcome.revoked) {
        logger.warn('Left workspace access in place: ownership could not be handed on', {
          workspaceId: grant.targetId,
          userId: params.userId,
          reason: outcome.reason,
        })
        return null
      }
      return [grant.targetId]
    }
    case 'org_role': {
      if (grant.targetId !== 'admin') return []
      const demoted = await setOrganizationRole(tx, params.organizationId, params.userId, 'member')
      if (demoted !== 'applied') return []
      /** An organization admin reaches every organization workspace; the demotion may end any of them. */
      const workspaces = await tx
        .select({ id: workspace.id })
        .from(workspace)
        .where(eq(workspace.organizationId, params.organizationId))
      return workspaces.map(({ id }) => id)
    }
    case 'permission_group':
      throw new Error('Permission groups are projected by projectPermissionGroupsTx')
  }
}

/**
 * Reads what one user's projection would change: the grants their groups' mappings call for,
 * what the directory granted before, and the access they actually hold. Writes nothing, so the
 * same answer serves the locked projection and the scheduled pass's unlocked look ahead.
 */
async function planUserProjection(
  executor: DbOrTx,
  params: { connectionId: string; organizationId: string; scimUserId: string; userId: string }
) {
  const current = await currentGrants(executor, params.scimUserId)
  const mapped = resolveDesiredGrants(await loadMappingRows(executor, params.scimUserId))
  const foreignWorkspaceIds = await findForeignWorkspaces(
    executor,
    [...mapped, ...current]
      .filter((grant) => grant.targetKind === 'workspace')
      .map((grant) => grant.targetId),
    params.organizationId
  )
  const desired = mapped.filter(
    (grant) => grant.targetKind !== 'workspace' || !foreignWorkspaceIds.has(grant.targetId)
  )
  const actual = await actualGrants(executor, {
    organizationId: params.organizationId,
    userId: params.userId,
    desired,
  })
  return { actual, foreignWorkspaceIds, plan: planGrantChanges(desired, current, actual) }
}

/**
 * Brings a user's Sim access in line with their directory groups.
 *
 * Idempotent by construction: it reads the desired set, reads what SCIM granted
 * before, and acts only on the difference. Running it twice changes nothing the
 * second time, which is what lets the reconcile job re-run it over every user
 * without a dry-run mode.
 */
export async function reconcileUserProjection(
  tx: DbTransaction,
  params: {
    connectionId: string
    organizationId: string
    scimUserId: string
    mode?: ProjectionMode
    /**
     * `skip` when the caller projects permission groups for everyone it touches itself, set-based,
     * with {@link projectPermissionGroupsTx}.
     */
    permissionGroups?: 'skip'
  }
): Promise<ProjectionDelta> {
  await acquireOrganizationMutationLock(tx, params.organizationId)
  const [record] = await tx
    .select({ userId: scimUser.userId, settings: scimConnection.settings })
    .from(scimUser)
    .innerJoin(scimConnection, eq(scimConnection.id, scimUser.connectionId))
    .where(
      and(
        eq(scimUser.id, params.scimUserId),
        eq(scimUser.connectionId, params.connectionId),
        eq(scimConnection.organizationId, params.organizationId)
      )
    )
    .limit(1)

  if (!record) return emptyDelta()

  /**
   * Taken before any target is touched. The organization lock is the root of
   * every write path that reaches these tables, so holding it first is what
   * rules out a deadlock with the settings routes and with concurrent syncs;
   * the permission-group leaf lock is only ever taken underneath it.
   */
  await acquireOrganizationUserMutationLocks(tx, {
    userId: record.userId,
    organizationIds: [params.organizationId],
  })

  const { actual, foreignWorkspaceIds, plan } = await planUserProjection(tx, {
    connectionId: params.connectionId,
    organizationId: params.organizationId,
    scimUserId: params.scimUserId,
    userId: record.userId,
  })
  if (foreignWorkspaceIds.size > 0) {
    logger.warn('Ignoring SCIM workspace mappings whose workspace left the organization', {
      connectionId: params.connectionId,
      workspaceIds: [...foreignWorkspaceIds],
    })
  }

  const delta = emptyDelta()
  const accessEndedIn = new Set<string>()
  const lockManualMembership = record.settings.lockManualMembership === true

  /** Withdrawals first, so a move between groups frees its workspace slot. */
  for (const grant of plan.withdraw.filter(isAccessGrant)) {
    const accessEnded = await withdrawGrant(tx, {
      organizationId: params.organizationId,
      userId: record.userId,
      grant,
      lockManualMembership,
      foreignWorkspaceIds,
    })
    if (!accessEnded) {
      if (!delta.accessKept.includes(params.scimUserId)) delta.accessKept.push(params.scimUserId)
      continue
    }
    await tx
      .delete(scimProjectionGrant)
      .where(
        and(
          eq(scimProjectionGrant.scimUserId, params.scimUserId),
          eq(scimProjectionGrant.targetKind, grant.targetKind),
          eq(scimProjectionGrant.targetId, grant.targetId)
        )
      )
    delta.removed.push(grant)
    for (const workspaceId of accessEnded) accessEndedIn.add(workspaceId)
  }

  const applications = params.mode === 'withdraw-only' ? [] : plan.apply
  for (const { grant, previousGrant } of applications.filter(({ grant }) => isAccessGrant(grant))) {
    const currentPermission =
      grant.targetKind === 'workspace'
        ? (actual.find(
            (observed) =>
              observed.targetKind === 'workspace' && observed.targetId === grant.targetId
          )?.permissionType ?? null)
        : null
    let baselinePermission = previousGrant?.baselinePermission ?? null
    if (
      currentPermission &&
      (!previousGrant ||
        previousGrant.origin === 'adopted' ||
        (previousGrant.permissionType &&
          permissionRank(currentPermission) > permissionRank(previousGrant.permissionType))) &&
      (!baselinePermission ||
        permissionRank(currentPermission) > permissionRank(baselinePermission))
    ) {
      baselinePermission = currentPermission
    }
    const applied = await applyGrant(tx, {
      organizationId: params.organizationId,
      userId: record.userId,
      grant,
      previousGrant,
      baselinePermission,
      lockManualMembership,
    })
    if (applied === 'skipped') continue
    /**
     * Every satisfied mapping is recorded, so the next pass plans nothing for
     * it. Access the person already held by hand is recorded as adopted: the
     * directory knows the mapping is met but does not own the access, and a
     * later withdrawal leaves it alone.
     */
    await tx
      .insert(scimProjectionGrant)
      .values({
        id: generateId(),
        connectionId: params.connectionId,
        scimUserId: params.scimUserId,
        targetKind: grant.targetKind,
        targetId: grant.targetId,
        permissionType: grant.permissionType ?? null,
        baselinePermission,
        origin: applied === 'applied' ? 'directory' : 'adopted',
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [
          scimProjectionGrant.scimUserId,
          scimProjectionGrant.targetKind,
          scimProjectionGrant.targetId,
        ],
        set: {
          permissionType: grant.permissionType ?? null,
          baselinePermission,
          ...(applied === 'applied' ? { origin: 'directory' } : {}),
          updatedAt: new Date(),
        },
      })

    if (applied !== 'applied') continue
    if (previousGrant?.permissionType) delta.raised.push(grant)
    else delta.added.push(grant)
  }

  /**
   * Runs are judged once every withdrawal and grant above is in place: a run in
   * a workspace this pass takes away and gives back, by grant or by role, keeps
   * going.
   */
  if (params.permissionGroups !== 'skip') {
    const policies = await projectPermissionGroupsTx(tx, {
      connectionId: params.connectionId,
      organizationId: params.organizationId,
      scimUserIds: [params.scimUserId],
      withdrawOnly: params.mode === 'withdraw-only',
      withdrawScimUserIds: delta.accessKept.length > 0 ? [] : [params.scimUserId],
    })
    delta.added.push(...policies.added)
    delta.removed.push(...policies.removed)
  }

  delta.stoppedRuns = await stopRunsWithoutWorkspaceAccessTx(tx, record.userId, [...accessEndedIn])
  return delta
}

/** How long a bounded batch waits for one person's own locks before leaving them for later. */
const PERSON_LOCK_TIMEOUT_MS = 250
/** PostgreSQL's lock-not-available code, raised when a capped lock wait times out. */
const PG_LOCK_NOT_AVAILABLE = '55P03'
/** How long a bounded batch waits for the permission-group lock its closing policy pass takes. */
const POLICY_LOCK_TIMEOUT_MS = 2_000

/**
 * Projects several users in the caller's transaction: each one's workspace and role grants, then
 * one set-based permission-group pass for all of them, last. A person whose access a withdrawal
 * had to leave in place keeps their policies with it.
 *
 * Lock order: the organization lock heads it, every user's own locks follow, and the
 * permission-group leaf comes once, at the very end. Nothing here takes an advisory lock after the
 * leaf, so a transaction that holds a user lock and then waits for the leaf (workspace creation
 * does) can never be waited on by this one.
 *
 * With `maxHoldMs` the batch is bounded: its clock starts once the organization lock is granted,
 * it takes on no one new once that long has passed, and every lock wait after that, advisory or
 * row, whoever's helper asks for it, is capped at {@link PERSON_LOCK_TIMEOUT_MS}
 * (`capLockTimeout`). Each person runs in a savepoint; the person who times out or fails is rolled
 * back alone and ends the batch, everyone before them committing with it. The policy pass then
 * covers exactly the people the batch keeps, waiting at most {@link POLICY_LOCK_TIMEOUT_MS} for
 * the permission-group lock. The bound limits the work a batch takes on, not a
 * stall of the app process itself, which keeps the lock for as long as it lasts.
 */
async function projectUsersTx(
  tx: DbTransaction,
  params: {
    connectionId: string
    organizationId: string
    scimUserIds: string[]
    mode?: ProjectionMode
    permissionGroups?: 'skip'
    maxHoldMs?: number
  }
): Promise<{
  delta: ProjectionDelta
  projected: string[]
  failed: string | null
  failedOnLockWait: boolean
}> {
  const total = emptyDelta()
  const projected: string[] = []
  let failed: string | null = null
  let failedOnLockWait = false
  const bounded = params.maxHoldMs !== undefined
  await acquireOrganizationMutationLock(tx, params.organizationId)
  /**
   * Read again under the lock, which switching a connection off also takes, so a batch that
   * commits after the switch grants nothing, however long ago its caller resolved the mode.
   */
  const mode =
    params.mode === 'withdraw-only'
      ? params.mode
      : await projectionModeFor(params.connectionId, params.organizationId, tx)
  if (bounded) await capLockTimeout(tx, PERSON_LOCK_TIMEOUT_MS)
  const startedAt = Date.now()
  for (const scimUserId of params.scimUserIds) {
    if (bounded && projected.length > 0 && Date.now() - startedAt >= (params.maxHoldMs ?? 0)) {
      break
    }
    const person = {
      connectionId: params.connectionId,
      organizationId: params.organizationId,
      scimUserId,
      mode,
      permissionGroups: 'skip' as const,
    }
    let delta: ProjectionDelta
    if (!bounded) {
      delta = await reconcileUserProjection(tx, person)
    } else {
      try {
        delta = await tx.transaction((savepoint) => reconcileUserProjection(savepoint, person))
      } catch (error) {
        logger.warn('Left a directory user for a later batch', {
          organizationId: params.organizationId,
          scimUserId,
          error: getErrorMessage(error),
        })
        failed = scimUserId
        failedOnLockWait = getPostgresErrorCode(error) === PG_LOCK_NOT_AVAILABLE
        break
      }
    }
    addChanges(total, delta)
    total.stoppedRuns.push(...delta.stoppedRuns)
    projected.push(scimUserId)
  }
  if (params.permissionGroups !== 'skip' && projected.length > 0) {
    /**
     * The permission-group lock is held briefly but often (token refresh, workspace policy), and
     * failing here would roll back everyone above, so its wait gets a longer, still bounded, cap.
     */
    if (bounded) await capLockTimeout(tx, POLICY_LOCK_TIMEOUT_MS)
    const kept = new Set(total.accessKept)
    const policies = await projectPermissionGroupsTx(tx, {
      connectionId: params.connectionId,
      organizationId: params.organizationId,
      scimUserIds: projected,
      withdrawOnly: mode === 'withdraw-only',
      withdrawScimUserIds: projected.filter((scimUserId) => !kept.has(scimUserId)),
    })
    total.added.push(...policies.added)
    total.removed.push(...policies.removed)
  }
  return { delta: total, projected, failed, failedOnLockWait }
}

/** Reconciles several users, in a stable order so concurrent syncs cannot deadlock. */
export async function reconcileUsersProjection(
  tx: DbTransaction,
  params: {
    connectionId: string
    organizationId: string
    scimUserIds: string[]
    mode?: ProjectionMode
    permissionGroups?: 'skip'
  }
): Promise<ProjectionDelta> {
  const { delta } = await projectUsersTx(tx, {
    ...params,
    scimUserIds: [...new Set(params.scimUserIds)].sort(),
  })
  return delta
}

/**
 * Projects users in the order given, in one bounded transaction (see `projectUsersTx`), so its
 * hold on the organization lock does not grow with load or with one person's lock waits. Returns
 * how many of `scimUserIds`, from the start, it projected, the person after them it had to
 * leave, if any, and whether a capped lock wait is what left them; their stopped runs are
 * delivered once it commits.
 */
export async function reconcileUsersProjectionWithin(params: {
  connectionId: string
  organizationId: string
  scimUserIds: string[]
  mode?: ProjectionMode
  maxHoldMs: number
}): Promise<{ projected: number; failed: string | null; failedOnLockWait: boolean }> {
  const { delta, projected, failed, failedOnLockWait } = await db.transaction((tx) =>
    projectUsersTx(tx, params)
  )
  deliverRunStops(delta.stoppedRuns)
  return { projected: projected.length, failed, failedOnLockWait }
}

/**
 * Reconciles many users in transactions of a bounded size.
 *
 * For callers that are not already inside a transaction — the reconcile job,
 * and an administrator changing a mapping on a large group. One transaction over
 * thousands of users would hold the organization's advisory locks for its whole
 * duration, blocking every invitation and role change in the tenant meanwhile.
 *
 * Each batch's stopped runs are delivered once that batch commits, so a later
 * batch that fails neither loses an earlier batch's Stops nor delivers its own.
 */
export async function reconcileUsersProjectionInBatches(params: {
  connectionId: string
  organizationId: string
  scimUserIds: string[]
  mode?: ProjectionMode
}): Promise<ProjectionChanges> {
  const changes: ProjectionChanges = { added: [], removed: [], raised: [], accessKept: [] }
  const ids = [...new Set(params.scimUserIds)].sort()
  for (let start = 0; start < ids.length; start += PROJECTION_BATCH_SIZE) {
    const { stoppedRuns, ...batch } = await db.transaction((tx) =>
      reconcileUsersProjection(tx, {
        ...params,
        scimUserIds: ids.slice(start, start + PROJECTION_BATCH_SIZE),
      })
    )
    deliverRunStops(stoppedRuns)
    addChanges(changes, batch)
  }
  return changes
}

/**
 * Whether projecting a plan would change anything. Withdraw-only projection grants nothing and
 * leaves policies alone; a permission-group grant the group would refuse, or one whose group is
 * gone, waits on an administrator and is not drift.
 */
async function wouldChange(
  executor: DbOrTx,
  params: { organizationId: string; mode?: ProjectionMode },
  userId: string,
  plan: ReturnType<typeof planGrantChanges>
): Promise<boolean> {
  const withdrawals = plan.withdraw.filter(
    (grant) => params.mode !== 'withdraw-only' || isAccessGrant(grant)
  )
  if (withdrawals.length > 0) return true
  if (params.mode === 'withdraw-only') return false
  if (plan.apply.some(({ grant }) => isAccessGrant(grant))) return true
  const policies = plan.apply.map(({ grant }) => grant.targetId)
  if (policies.length === 0) return false
  const refused = await refusedPolicyGrants(executor, {
    organizationId: params.organizationId,
    userId,
    groupIds: policies,
  })
  return policies.some((groupId) => !refused.has(groupId))
}

/**
 * The users among `scimUserIds` whose projection would change something now, read without any
 * lock from one consistent snapshot.
 *
 * For the scheduled pass, which would otherwise take the organization lock for every directory
 * user every hour to find, almost always, nothing to do. A user left out is one whose recorded
 * grants, desired grants and actual access already agree at the snapshot; a change committed
 * after it is projected by the write that made it, and drift that persists is seen by the next
 * pass. The locked projection plans again before it writes, so a user listed here needlessly
 * costs only that.
 */
export async function findUsersNeedingProjection(params: {
  connectionId: string
  organizationId: string
  scimUserIds: string[]
  mode?: ProjectionMode
}): Promise<string[]> {
  if (params.scimUserIds.length === 0) return []
  return db.transaction(
    async (tx) => {
      const records = await tx
        .select({ id: scimUser.id, userId: scimUser.userId })
        .from(scimUser)
        .where(
          and(
            eq(scimUser.connectionId, params.connectionId),
            inArray(scimUser.id, params.scimUserIds)
          )
        )
      const needed: string[] = []
      for (const record of records) {
        const { plan } = await planUserProjection(tx, {
          connectionId: params.connectionId,
          organizationId: params.organizationId,
          scimUserId: record.id,
          userId: record.userId,
        })
        if (await wouldChange(tx, params, record.userId, plan)) needed.push(record.id)
      }
      return needed
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' }
  )
}
