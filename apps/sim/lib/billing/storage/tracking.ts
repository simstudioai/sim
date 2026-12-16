/**
 * Storage usage tracking for durable workspace and payer ledgers.
 *
 * Storage counter row locks are `FOR NO KEY UPDATE`, never `FOR UPDATE`. The
 * `workspace`, `organization`, and `user_stats` rows these transactions lock
 * are foreign-key parents (49 tables reference `workspace` alone), so any
 * insert or update of a child row — a `workspace_files` row in this very
 * transaction — implicitly takes `FOR KEY SHARE` on the parent first. A later
 * `FOR UPDATE` on the same row is then a lock upgrade, and two concurrent
 * uploads or deletes in one workspace deadlock on it. `FOR NO KEY UPDATE`
 * does not conflict with `FOR KEY SHARE`, yet still conflicts with itself and
 * with `FOR UPDATE`, so writers remain serialized against each other and
 * against payer transfers. It is exactly the lock a plain `UPDATE` of these
 * non-key counters takes anyway. The only key columns on these tables are
 * `workspace.id`, `workspace.inbox_provider_id`, `organization.id`,
 * `user_stats.id`, and `user_stats.user_id`, and no path under these locks
 * writes any of them or deletes a locked row.
 */

import { organization, project, userStats, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { isRecordLike } from '@sim/utils/object'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { maybeNotifyLimit } from '@/lib/billing/core/limit-notifications'
import { payerOrganizationIdSql } from '@/lib/billing/core/payer-organization'
import type { HighestPrioritySubscription } from '@/lib/billing/core/plan'
import { createUserStatsIfMissing } from '@/lib/billing/core/usage'
import type { BillingEntity } from '@/lib/billing/core/usage-log'
import type {
  ProjectStorageBillingContext,
  StorageBillingContext,
  StoragePayerContext,
} from '@/lib/billing/storage/context'
import {
  compareStoragePayerKeys,
  getLegacyStorageBillingEntity,
  getStoragePayerKey,
} from '@/lib/billing/storage/entity'
import {
  getStorageLimitForBillingContext,
  getStorageUsageForBillingContext,
  getUserStorageLimit,
  getUserStorageUsage,
  isStorageEnforcementEnabled,
  StorageLimitExceededError,
} from '@/lib/billing/storage/limits'
import { isOrgScopedSubscription } from '@/lib/billing/subscriptions/utils'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { lockProject } from '@/lib/projects/membership'

const logger = createLogger('StorageTracking')

type StorageCounterMutation = 'increment' | 'decrement'

interface WorkspaceStorageMutationResult {
  updatedUsage: number
}

interface LockedWorkspaceStorage {
  id: string
  billedAccountUserId: string
  /** The paying organization, null when the billed account pays personally. */
  organizationId: string | null
  storageUsedBytes: number
}

export interface WorkspaceStorageUsageDelta {
  context: StorageBillingContext
  deltaBytes: number
}

export interface LegacyStorageUsageDelta {
  deltaBytes: number
  subscription: HighestPrioritySubscription | null
  userId: string
}

interface AggregatedPayerStorageDelta {
  billingEntity: BillingEntity
  deltaBytes: number
  maximumUsage?: number
  required: boolean
}

/** Format bytes as a `GB` label for usage-limit emails (2dp usage, whole-number limit). */
function formatGb(bytes: number, decimals: number): string {
  return `${(bytes / 1024 ** 3).toFixed(decimals)} GB`
}

/**
 * Reads the updated counter from a PostgreSQL `RETURNING` result.
 */
function readReturnedStorageUsage(value: unknown): number | undefined {
  if (!Array.isArray(value) || value.length === 0 || !isRecordLike(value[0])) return undefined
  const storageUsedBytes = value[0].storageUsedBytes
  return typeof storageUsedBytes === 'number' && Number.isFinite(storageUsedBytes)
    ? storageUsedBytes
    : undefined
}

/**
 * Atomically mutates one user or organization storage counter and returns the
 * updated value when PostgreSQL reports the matching row. Decrements clamp at
 * zero; rollout-era ledgers may lag behind billable rows, so underflow is
 * repaired by reconciliation rather than failing the caller's transaction.
 */
async function mutateStorageUsage(
  executor: DbOrTx,
  billingEntity: Readonly<BillingEntity>,
  bytes: number,
  mutation: StorageCounterMutation,
  maximumUsage?: number
): Promise<number | undefined> {
  if (billingEntity.type === 'organization') {
    const storageUsedBytes =
      mutation === 'increment'
        ? sql`${organization.storageUsedBytes} + ${bytes}`
        : sql`GREATEST(0, ${organization.storageUsedBytes} - ${bytes})`
    const returned: unknown = await executor
      .update(organization)
      .set({ storageUsedBytes })
      .where(
        and(
          eq(organization.id, billingEntity.id),
          maximumUsage !== undefined && mutation === 'increment'
            ? sql`${organization.storageUsedBytes} + ${bytes} <= ${maximumUsage}`
            : undefined
        )
      )
      .returning({ storageUsedBytes: organization.storageUsedBytes })
    return readReturnedStorageUsage(returned)
  }

  const storageUsedBytes =
    mutation === 'increment'
      ? sql`${userStats.storageUsedBytes} + ${bytes}`
      : sql`GREATEST(0, ${userStats.storageUsedBytes} - ${bytes})`
  const returned: unknown = await executor
    .update(userStats)
    .set({ storageUsedBytes })
    .where(
      and(
        eq(userStats.userId, billingEntity.id),
        maximumUsage !== undefined && mutation === 'increment'
          ? sql`${userStats.storageUsedBytes} + ${bytes} <= ${maximumUsage}`
          : undefined
      )
    )
    .returning({ storageUsedBytes: userStats.storageUsedBytes })
  return readReturnedStorageUsage(returned)
}

/**
 * Reads the payer ledger, locking it after the owner row has been locked unless `lock` is false.
 * `FOR NO KEY UPDATE` for the reason documented at the top of this module.
 */
async function readStorageUsageInTx(
  tx: DbOrTx,
  billingEntity: Readonly<BillingEntity>,
  lock = true
): Promise<number> {
  if (billingEntity.type === 'organization') {
    const query = tx
      .select({ storageUsedBytes: organization.storageUsedBytes })
      .from(organization)
      .where(eq(organization.id, billingEntity.id))
    const [row] = lock ? await query.for('no key update').limit(1) : await query.limit(1)
    if (!row) throw new Error(`Storage payer organization:${billingEntity.id} not found`)
    return row.storageUsedBytes
  }

  const query = tx
    .select({ storageUsedBytes: userStats.storageUsedBytes })
    .from(userStats)
    .where(eq(userStats.userId, billingEntity.id))
  const [row] = lock ? await query.for('no key update').limit(1) : await query.limit(1)
  if (!row) throw new Error(`Storage payer user:${billingEntity.id} not found`)
  return row.storageUsedBytes
}

/**
 * Returns the payer currently routed by a locked workspace row.
 */
function getWorkspaceBillingEntity(row: LockedWorkspaceStorage): BillingEntity {
  return row.organizationId
    ? { type: 'organization', id: row.organizationId }
    : { type: 'user', id: row.billedAccountUserId }
}

/** The payer the locked workspace row routes storage to, when it is still `context`'s; else `null`. */
function contextPayerOf(
  row: LockedWorkspaceStorage,
  context: StorageBillingContext
): BillingEntity | null {
  const current = getWorkspaceBillingEntity(row)
  return row.id === context.workspaceId &&
    current.type === context.billingEntity.type &&
    current.id === context.billingEntity.id &&
    row.billedAccountUserId === context.billedAccountUserId
    ? current
    : null
}

/**
 * Rejects an optimistic storage context when the workspace payer changed before
 * the transaction acquired its lock.
 */
function assertWorkspaceStorageContext(
  row: LockedWorkspaceStorage,
  context: StorageBillingContext
): BillingEntity {
  const payer = contextPayerOf(row, context)
  if (!payer) {
    throw new Error(
      `Storage payer changed for workspace ${context.workspaceId}; resolve a fresh billing context`
    )
  }
  return payer
}

/**
 * Whether the workspace still routes storage to the payer `context` resolved before `tx` opened.
 * Locks the workspace row as {@link lockWorkspaceStorageForMutationInTx} does (taking its place in
 * the lock order), so no payer transfer moves the workspace before `tx` ends.
 */
export async function isWorkspaceStoragePayerInTx(
  tx: DbOrTx,
  context: StorageBillingContext
): Promise<boolean> {
  const row = await lockWorkspaceStorageForMutationInTx(tx, context.workspaceId)
  return contextPayerOf(row, context) !== null
}

/**
 * Locks the asserted owner before directory/file/version mutation. The caller holds lifecycle
 * locks and owns the transaction. The one-shot signed delta admits finalization, not a
 * reservation. The shared payer is locked last, only when a non-zero delta is applied: workspace
 * files update both ledgers (`undefined` for zero); Projects update only the payer and report its
 * usage, read unlocked for zero. Locking the Project row here keeps the payer it names fixed.
 */
export async function prepareFileStorageMutationInTx(
  tx: DbTransaction,
  context: ProjectStorageBillingContext | StorageBillingContext
): Promise<{ applyDelta(deltaBytes: number): Promise<number | undefined> }> {
  const limit = isStorageEnforcementEnabled()
    ? getStorageLimitForBillingContext(context)
    : undefined
  let applied = false
  const admitDelta = (deltaBytes: number) => {
    if (applied) throw new Error('File storage delta was already applied')
    if (!Number.isSafeInteger(deltaBytes)) throw new Error('Invalid file storage delta')
    applied = true
  }
  if ('workspaceId' in context) {
    assertWorkspaceStorageContext(
      await lockWorkspaceStorageForMutationInTx(tx, context.workspaceId),
      context
    )
    return {
      async applyDelta(deltaBytes) {
        admitDelta(deltaBytes)
        if (deltaBytes === 0) return undefined
        const result = await mutateWorkspaceStorageUsage(
          tx,
          context.workspaceId,
          Math.abs(deltaBytes),
          deltaBytes > 0 ? 'increment' : 'decrement',
          limit,
          context
        )
        return result.updatedUsage
      },
    }
  }
  await lockProject(tx, context.projectId)
  const [owner] = await tx
    .select({
      ownerId: project.ownerId,
      organizationId: project.organizationId,
      payerOrganizationId: payerOrganizationIdSql(project.organizationId),
    })
    .from(project)
    .where(eq(project.id, context.projectId))
    .for('update')
    .limit(1)
  if (!owner) throw new Error(`Project ${context.projectId} not found for storage accounting`)
  const billingEntity: BillingEntity = owner.payerOrganizationId
    ? { type: 'organization', id: owner.payerOrganizationId }
    : { type: 'user', id: owner.ownerId }
  if (
    owner.ownerId !== context.ownerId ||
    owner.organizationId !== context.organizationId ||
    billingEntity.type !== context.billingEntity.type ||
    billingEntity.id !== context.billingEntity.id ||
    (!owner.payerOrganizationId && context.billedAccountUserId !== owner.ownerId)
  ) {
    throw new Error(
      `Storage payer changed for Project ${context.projectId}; resolve a fresh billing context`
    )
  }
  return {
    async applyDelta(deltaBytes) {
      admitDelta(deltaBytes)
      const latestUsage = await readStorageUsageInTx(tx, billingEntity, deltaBytes !== 0)
      if (!Number.isSafeInteger(latestUsage) || latestUsage < 0) {
        throw new Error(`Invalid storage usage for payer ${getStoragePayerKey(billingEntity)}`)
      }
      const nextUsage = Math.max(0, latestUsage + deltaBytes)
      if (!Number.isSafeInteger(nextUsage)) throw new Error('Invalid file storage total')
      if (deltaBytes > 0 && limit !== undefined && nextUsage > limit) {
        throw new StorageLimitExceededError(
          `Storage limit exceeded. Used: ${(nextUsage / 1024 ** 3).toFixed(2)}GB, Limit: ${(limit / 1024 ** 3).toFixed(0)}GB`
        )
      }
      if (deltaBytes === 0) return latestUsage
      if (deltaBytes < 0 && latestUsage < -deltaBytes) {
        logger.error('Clamping Project storage payer ledger underflow', {
          projectId: context.projectId,
          payer: getStoragePayerKey(billingEntity),
          currentBytes: latestUsage,
          decrementBytes: -deltaBytes,
        })
      }
      const updated = await mutateStorageUsage(
        tx,
        billingEntity,
        Math.abs(deltaBytes),
        deltaBytes > 0 ? 'increment' : 'decrement',
        Math.min(limit ?? Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)
      )
      if (updated === undefined) {
        throw new StorageLimitExceededError(
          'Storage limit exceeded during Project file finalization'
        )
      }
      return updated
    },
  }
}

/**
 * Applies signed workspace and legacy storage deltas in the canonical lock
 * order: sorted workspace rows, sorted user payer rows, then sorted
 * organization payer rows. Negative historical drift is clamped and logged;
 * positive deltas retain quota admission.
 */
export async function applyStorageUsageDeltasInTx(
  tx: DbOrTx,
  params: {
    workspaceDeltas: WorkspaceStorageUsageDelta[]
    legacyDeltas: LegacyStorageUsageDelta[]
  }
): Promise<number | undefined> {
  const workspaceDeltaById = new Map<
    string,
    { context: StorageBillingContext; deltaBytes: number }
  >()
  for (const delta of params.workspaceDeltas) {
    if (!Number.isSafeInteger(delta.deltaBytes)) {
      throw new Error(`Invalid storage delta for workspace ${delta.context.workspaceId}`)
    }
    const existing = workspaceDeltaById.get(delta.context.workspaceId)
    if (existing) {
      assertWorkspaceStorageContext(
        {
          id: delta.context.workspaceId,
          billedAccountUserId: existing.context.billedAccountUserId,
          organizationId:
            existing.context.billingEntity.type === 'organization'
              ? existing.context.billingEntity.id
              : null,
          storageUsedBytes: 0,
        },
        delta.context
      )
      existing.deltaBytes += delta.deltaBytes
      if (!Number.isSafeInteger(existing.deltaBytes)) {
        throw new Error(`Storage delta exceeds the safe integer range`)
      }
    } else {
      workspaceDeltaById.set(delta.context.workspaceId, {
        context: delta.context,
        deltaBytes: delta.deltaBytes,
      })
    }
  }

  const workspaceIds = [...workspaceDeltaById.keys()].sort()
  const lockedWorkspaces =
    workspaceIds.length > 0
      ? await tx
          .select({
            id: workspace.id,
            billedAccountUserId: workspace.billedAccountUserId,
            organizationId: payerOrganizationIdSql(workspace.organizationId),
            storageUsedBytes: workspace.storageUsedBytes,
          })
          .from(workspace)
          .where(inArray(workspace.id, workspaceIds))
          .orderBy(asc(workspace.id))
          .for('no key update')
      : []
  const workspaceById = new Map(lockedWorkspaces.map((row) => [row.id, row]))

  const payerDeltaByKey = new Map<string, AggregatedPayerStorageDelta>()
  const addPayerDelta = (
    billingEntity: BillingEntity,
    deltaBytes: number,
    maximumUsage: number | undefined,
    required: boolean
  ) => {
    const key = getStoragePayerKey(billingEntity)
    const existing = payerDeltaByKey.get(key)
    const nextDelta = (existing?.deltaBytes ?? 0) + deltaBytes
    if (!Number.isSafeInteger(nextDelta)) {
      throw new Error(`Storage payer ${key} delta exceeds the safe integer range`)
    }
    payerDeltaByKey.set(key, {
      billingEntity,
      deltaBytes: nextDelta,
      maximumUsage:
        maximumUsage === undefined
          ? existing?.maximumUsage
          : existing?.maximumUsage === undefined
            ? maximumUsage
            : Math.min(existing.maximumUsage, maximumUsage),
      required: required || existing?.required === true,
    })
  }

  for (const workspaceId of workspaceIds) {
    const delta = workspaceDeltaById.get(workspaceId)
    const lockedWorkspace = workspaceById.get(workspaceId)
    if (!delta || !lockedWorkspace) {
      throw new Error(`Workspace ${workspaceId} not found for storage accounting`)
    }
    const billingEntity = assertWorkspaceStorageContext(lockedWorkspace, delta.context)
    addPayerDelta(
      billingEntity,
      delta.deltaBytes,
      delta.deltaBytes > 0 && isStorageEnforcementEnabled()
        ? getStorageLimitForBillingContext(delta.context)
        : undefined,
      true
    )
  }

  for (const delta of params.legacyDeltas) {
    if (!Number.isSafeInteger(delta.deltaBytes)) {
      throw new Error(`Invalid legacy storage delta for user ${delta.userId}`)
    }
    const billingEntity = getLegacyStorageBillingEntity(delta.userId, delta.subscription)
    const maximumUsage =
      delta.deltaBytes > 0 && isStorageEnforcementEnabled()
        ? await getUserStorageLimit(delta.userId, delta.subscription)
        : undefined
    addPayerDelta(billingEntity, delta.deltaBytes, maximumUsage, delta.deltaBytes > 0)
  }

  const sortedPayers = [...payerDeltaByKey.entries()].sort(([left], [right]) =>
    compareStoragePayerKeys(left, right)
  )
  const payerUsageByKey = new Map<string, number | null>(sortedPayers.map(([key]) => [key, null]))
  const userIds = sortedPayers.flatMap(([, payer]) =>
    payer.billingEntity.type === 'user' ? [payer.billingEntity.id] : []
  )
  const organizationIds = sortedPayers.flatMap(([, payer]) =>
    payer.billingEntity.type === 'organization' ? [payer.billingEntity.id] : []
  )

  if (userIds.length > 0) {
    const rows = await tx
      .select({ id: userStats.userId, storageUsedBytes: userStats.storageUsedBytes })
      .from(userStats)
      .where(inArray(userStats.userId, userIds))
      .orderBy(asc(userStats.userId))
      .for('no key update')
    for (const row of rows) {
      payerUsageByKey.set(getStoragePayerKey({ type: 'user', id: row.id }), row.storageUsedBytes)
    }
  }
  if (organizationIds.length > 0) {
    const rows = await tx
      .select({ id: organization.id, storageUsedBytes: organization.storageUsedBytes })
      .from(organization)
      .where(inArray(organization.id, organizationIds))
      .orderBy(asc(organization.id))
      .for('no key update')
    for (const row of rows) {
      payerUsageByKey.set(
        getStoragePayerKey({ type: 'organization', id: row.id }),
        row.storageUsedBytes
      )
    }
  }

  const nextPayerUsageByKey = new Map<string, number>()
  let destinationUpdatedUsage: number | undefined
  for (const [key, payerDelta] of sortedPayers) {
    const currentUsage = payerUsageByKey.get(key)
    if (currentUsage === null || currentUsage === undefined) {
      if (payerDelta.required) {
        throw new Error(`Storage payer ${key} not found`)
      }
      logger.error('Legacy storage payer is missing during decrement', {
        payer: key,
        decrementBytes: Math.max(0, -payerDelta.deltaBytes),
      })
      continue
    }

    const nextUsage = Math.max(0, currentUsage + payerDelta.deltaBytes)
    if (payerDelta.deltaBytes < 0 && currentUsage < -payerDelta.deltaBytes) {
      logger.error('Clamping storage payer ledger underflow', {
        payer: key,
        currentBytes: currentUsage,
        decrementBytes: -payerDelta.deltaBytes,
      })
    }
    if (
      payerDelta.deltaBytes > 0 &&
      payerDelta.maximumUsage !== undefined &&
      nextUsage > payerDelta.maximumUsage
    ) {
      throw new StorageLimitExceededError(
        `Storage limit exceeded. Used: ${(nextUsage / 1024 ** 3).toFixed(2)}GB, Limit: ${(payerDelta.maximumUsage / 1024 ** 3).toFixed(0)}GB`
      )
    }
    /**
     * A zero net delta (e.g. a same-payer workspace transfer) needs no payer
     * write; the existence check above already ran while the row was locked.
     */
    if (payerDelta.deltaBytes === 0) continue
    nextPayerUsageByKey.set(key, nextUsage)
    if (payerDelta.deltaBytes > 0) {
      destinationUpdatedUsage = nextUsage
    }
  }

  for (const workspaceId of workspaceIds) {
    const delta = workspaceDeltaById.get(workspaceId)
    const lockedWorkspace = workspaceById.get(workspaceId)
    if (!delta || !lockedWorkspace) continue
    if (delta.deltaBytes < 0 && lockedWorkspace.storageUsedBytes < -delta.deltaBytes) {
      logger.error('Clamping workspace storage ledger underflow', {
        workspaceId,
        currentBytes: lockedWorkspace.storageUsedBytes,
        decrementBytes: -delta.deltaBytes,
      })
    }
    await tx
      .update(workspace)
      .set({ storageUsedBytes: Math.max(0, lockedWorkspace.storageUsedBytes + delta.deltaBytes) })
      .where(eq(workspace.id, workspaceId))
  }

  for (const [key, payerDelta] of sortedPayers) {
    const nextUsage = nextPayerUsageByKey.get(key)
    if (nextUsage === undefined) continue
    if (payerDelta.billingEntity.type === 'user') {
      await tx
        .update(userStats)
        .set({ storageUsedBytes: nextUsage })
        .where(eq(userStats.userId, payerDelta.billingEntity.id))
    } else {
      await tx
        .update(organization)
        .set({ storageUsedBytes: nextUsage })
        .where(eq(organization.id, payerDelta.billingEntity.id))
    }
  }

  return destinationUpdatedUsage
}

/**
 * Locks the canonical workspace row before a file mutation that changes its storage ledger.
 *
 * Every workspace file writer takes its locks in one order: the Project lock (workspace writers
 * only; Project-owner directory operations take none), this workspace row,
 * the directory lock (only for operations that take one), the file rows and their writes (whose
 * search-index trigger upserts the one-per-workspace dispatch queue row), then the payer row when
 * a non-zero delta is applied. Call this before the directory lock and the first file write: a
 * writer that holds either and only then waits on the workspace row deadlocks with one that holds
 * the workspace row. Re-locking it later in the same transaction never waits.
 */
export async function lockWorkspaceStorageForMutationInTx(
  tx: DbOrTx,
  workspaceId: string
): Promise<LockedWorkspaceStorage> {
  const [workspacePayer] = await tx
    .select({
      billedAccountUserId: workspace.billedAccountUserId,
      organizationId: payerOrganizationIdSql(workspace.organizationId),
      storageUsedBytes: workspace.storageUsedBytes,
    })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .for('no key update')
    .limit(1)

  if (!workspacePayer) {
    throw new Error(`Workspace ${workspaceId} not found for storage accounting`)
  }

  return { id: workspaceId, ...workspacePayer }
}

/**
 * Mutates the durable workspace total and its current routed payer as one
 * transaction. The workspace row is the serialization point shared with payer
 * transfers, so an upload/delete is wholly before or wholly after a move.
 *
 * The pre-resolved billing context is an optimistic payer assertion. A payer
 * change forces the caller to resolve a fresh context instead of silently
 * charging a different account with stale quota metadata.
 */
async function mutateWorkspaceStorageUsage(
  tx: DbOrTx,
  workspaceId: string,
  bytes: number,
  mutation: StorageCounterMutation,
  maximumUsage: number | undefined,
  context: StorageBillingContext
): Promise<WorkspaceStorageMutationResult> {
  const workspacePayer = await lockWorkspaceStorageForMutationInTx(tx, workspaceId)

  const billingEntity = assertWorkspaceStorageContext(workspacePayer, context)
  const currentPayerUsage = await readStorageUsageInTx(tx, billingEntity)

  if (mutation === 'decrement' && workspacePayer.storageUsedBytes < bytes) {
    logger.error('Clamping workspace storage ledger underflow', {
      workspaceId,
      currentBytes: workspacePayer.storageUsedBytes,
      decrementBytes: bytes,
    })
  }
  if (mutation === 'decrement' && currentPayerUsage < bytes) {
    logger.error('Clamping storage payer ledger underflow', {
      payer: getStoragePayerKey(billingEntity),
      currentBytes: currentPayerUsage,
      decrementBytes: bytes,
    })
  }
  if (
    mutation === 'increment' &&
    maximumUsage !== undefined &&
    currentPayerUsage + bytes > maximumUsage
  ) {
    const newUsage = currentPayerUsage + bytes
    throw new StorageLimitExceededError(
      `Storage limit exceeded. Used: ${(newUsage / 1024 ** 3).toFixed(2)}GB, Limit: ${(maximumUsage / 1024 ** 3).toFixed(0)}GB`
    )
  }

  const nextWorkspaceUsage =
    mutation === 'increment'
      ? workspacePayer.storageUsedBytes + bytes
      : Math.max(0, workspacePayer.storageUsedBytes - bytes)

  if (bytes > 0) {
    await tx
      .update(workspace)
      .set({ storageUsedBytes: nextWorkspaceUsage })
      .where(eq(workspace.id, workspaceId))

    const updatedUsage = await mutateStorageUsage(tx, billingEntity, bytes, mutation)
    if (updatedUsage === undefined) {
      throw new Error(
        `Storage payer ${billingEntity.type}:${billingEntity.id} is missing for workspace ${workspaceId}`
      )
    }

    return { updatedUsage }
  }

  return { updatedUsage: currentPayerUsage }
}

/**
 * Evaluates storage notifications against the same immutable payer used for
 * the counter mutation.
 */
export async function maybeNotifyStorageLimitForBillingContext(
  context: StoragePayerContext & { readonly workspaceId?: string },
  updatedUsage?: number,
  rearmOnly = false
): Promise<void> {
  if (!isStorageEnforcementEnabled()) return

  try {
    const [usage, limit] = await Promise.all([
      updatedUsage === undefined
        ? getStorageUsageForBillingContext(context)
        : Promise.resolve(updatedUsage),
      Promise.resolve(getStorageLimitForBillingContext(context)),
    ])

    await maybeNotifyLimit({
      category: 'storage',
      billedUserId: context.billedAccountUserId,
      billingEntity: context.billingEntity,
      workspaceId: context.workspaceId,
      currentUsage: usage,
      limit,
      usageLabel: formatGb(usage, 2),
      limitLabel: formatGb(limit, 0),
      rearmOnly,
    })
  } catch (error) {
    logger.error('Error evaluating payer storage notification:', error)
  }
}

/**
 * Decrements the exact workspace payer's storage counter inside an existing
 * transaction.
 */
export async function decrementStorageUsageForBillingContextInTx(
  tx: DbOrTx,
  context: StorageBillingContext,
  bytes: number
): Promise<void> {
  if (bytes <= 0) return
  await mutateWorkspaceStorageUsage(tx, context.workspaceId, bytes, 'decrement', undefined, context)
}

/**
 * Increments one workspace and its current payer inside an existing
 * transaction. Used when the billable metadata row is inserted in that same
 * transaction.
 */
export async function incrementStorageUsageForBillingContextInTx(
  tx: DbOrTx,
  context: StorageBillingContext,
  bytes: number
): Promise<number | undefined> {
  if (bytes <= 0) return undefined
  const limit = isStorageEnforcementEnabled()
    ? getStorageLimitForBillingContext(context)
    : undefined
  const result = await mutateWorkspaceStorageUsage(
    tx,
    context.workspaceId,
    bytes,
    'increment',
    limit,
    context
  )
  return result.updatedUsage
}

/**
 * Increments one workspace and its current payer for bytes whose admission was
 * already decided, such as documents a connector removal accepted and a
 * background job now releases page by page. Never refuses: a page that could
 * cross the limit after admission would otherwise leave the release half done.
 */
export async function incrementAdmittedStorageUsageForBillingContextInTx(
  tx: DbOrTx,
  context: StorageBillingContext,
  bytes: number
): Promise<number | undefined> {
  if (bytes <= 0) return undefined
  const result = await mutateWorkspaceStorageUsage(
    tx,
    context.workspaceId,
    bytes,
    'increment',
    undefined,
    context
  )
  return result.updatedUsage
}

/**
 * Atomically check quota and increment a user's (or their org's) storage
 * counter inside an existing transaction, using a pre-resolved subscription.
 * The check and the increment are a single conditional `UPDATE`, so two
 * concurrent callers can no longer both read the same pre-increment usage,
 * both pass the check, and both commit past the limit — the second caller's
 * `UPDATE` re-evaluates the WHERE clause against the first caller's already
 * -committed-within-the-same-DB-round-trip row and correctly fails. Replaces
 * the old read-then-decide-then-increment-after-commit split, which left a
 * window between the read and the increment. This helper does not send
 * notifications because it runs mid-transaction.
 *
 * For a personal (non-org-scoped) `userId`, this first creates a missing
 * `userStats` row on `tx` with `createUserStatsIfMissing` — a documented
 * possibility for OAuth account linking — because the conditional `UPDATE`
 * below matches 0 rows, and therefore reads as "quota exceeded", if that row
 * doesn't exist yet. It runs on `tx` rather than the standalone `db` client,
 * which would open a second pooled connection while this transaction's is held.
 */
export async function checkAndIncrementStorageUsageInTx(
  tx: DbOrTx,
  sub: HighestPrioritySubscription | null,
  userId: string,
  bytes: number
): Promise<{ allowed: boolean; currentUsage: number; limit: number; error?: string }> {
  if (!isStorageEnforcementEnabled()) {
    return { allowed: true, currentUsage: 0, limit: Number.MAX_SAFE_INTEGER }
  }

  const limit = await getUserStorageLimit(userId, sub)

  if (bytes <= 0) {
    return { allowed: true, currentUsage: await getUserStorageUsage(userId, sub), limit }
  }

  const orgScoped = isOrgScopedSubscription(sub, userId) && sub

  if (!orgScoped) await createUserStatsIfMissing(tx, userId)

  const [updated] = orgScoped
    ? await tx
        .update(organization)
        .set({ storageUsedBytes: sql`${organization.storageUsedBytes} + ${bytes}` })
        .where(
          and(
            eq(organization.id, sub.referenceId),
            sql`${organization.storageUsedBytes} + ${bytes} <= ${limit}`
          )
        )
        .returning({ storageUsedBytes: organization.storageUsedBytes })
    : await tx
        .update(userStats)
        .set({ storageUsedBytes: sql`${userStats.storageUsedBytes} + ${bytes}` })
        .where(
          and(
            eq(userStats.userId, userId),
            sql`${userStats.storageUsedBytes} + ${bytes} <= ${limit}`
          )
        )
        .returning({ storageUsedBytes: userStats.storageUsedBytes })

  if (updated) {
    return { allowed: true, currentUsage: updated.storageUsedBytes - bytes, limit }
  }

  const currentUsage = await getUserStorageUsage(userId, sub)
  const newUsage = currentUsage + bytes
  return {
    allowed: false,
    currentUsage,
    limit,
    error: `Storage limit exceeded. Used: ${(newUsage / (1024 * 1024 * 1024)).toFixed(2)}GB, Limit: ${(limit / (1024 * 1024 * 1024)).toFixed(0)}GB`,
  }
}
