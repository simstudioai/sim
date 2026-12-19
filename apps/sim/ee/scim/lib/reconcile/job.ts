import { db } from '@sim/db'
import { scimConnection, type ScimConnectionSettings, scimGroup } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import {
  autoMapPermissionGroupByName,
  autoMapPermissionGroupByNameIsCurrent,
  settleMappedPermissionGroupsExplicit,
} from '@/ee/scim/lib/projection/auto-map'
import { recoverDeadLetteredProjections } from '@/ee/scim/lib/projection/deferred'
import {
  findUsersNeedingProjection,
  PROJECTION_BATCH_SIZE,
  projectionModeFor,
  reconcileUsersProjectionInBatches,
} from '@/ee/scim/lib/projection/reconcile-user'
import { listScimGroupsForReconcile } from '@/ee/scim/lib/repository/groups'
import { listScimUserIds } from '@/ee/scim/lib/repository/users'
import { pruneScimRequestLog } from '@/ee/scim/lib/request-log'

const logger = createLogger('ScimReconcile')

/**
 * The scheduled drift pass.
 *
 * Group mappings are applied when membership changes, so in the ordinary case
 * this finds nothing. It exists for the cases where the ordinary path could not
 * finish: a post-commit effect that failed, a manual change made while
 * managed-membership locking was off, or a mapping edited against a target that
 * was concurrently deleted. Re-running the projection is idempotent, so a pass
 * that finds nothing writes nothing.
 */

/** How long a claimed lease is honored before another run may take it over. */
const LEASE_TTL_MS = 15 * 60 * 1000

/**
 * How often a connection is swept when nothing else triggers it.
 *
 * The cron fires hourly and stamps `reconciledAt` at the end of a pass, so a
 * connection is due on the next tick only if this interval is comfortably
 * shorter than the cron period; an interval equal to it would skip every other
 * tick. Fifty minutes keeps the once-an-hour guarantee the docs make.
 */
const RECONCILE_INTERVAL_MS = 50 * 60 * 1000

/**
 * Directory users or groups read per page. A page is checked without any lock; only the few that
 * need a change are then written, a projection batch per locked transaction.
 */
const RECONCILE_PAGE_SIZE = 200

export interface ScimReconcileReport {
  connectionId: string
  reconciledUsers: number
  grantsAdded: number
  grantsRemoved: number
}

/**
 * Claims a connection with a single conditional update.
 *
 * The compare-and-set is the claim: two schedulers racing produce one winner,
 * because only one `UPDATE` can match a row whose lease is free or stale.
 */
async function acquireLease(connectionId: string, runId: string): Promise<boolean> {
  const staleBefore = new Date(Date.now() - LEASE_TTL_MS)
  const claimed = await db
    .update(scimConnection)
    .set({ reconcileLockToken: runId, reconcileLeaseAt: new Date() })
    .where(
      and(
        eq(scimConnection.id, connectionId),
        or(
          isNull(scimConnection.reconcileLockToken),
          lt(scimConnection.reconcileLeaseAt, staleBefore)
        )
      )
    )
    .returning({ id: scimConnection.id })
  return claimed.length > 0
}

/** Whether this run still holds the connection; a run past the TTL may have been superseded. */
async function holdsLease(connectionId: string, runId: string): Promise<boolean> {
  const [row] = await db
    .select({ token: scimConnection.reconcileLockToken })
    .from(scimConnection)
    .where(eq(scimConnection.id, connectionId))
    .limit(1)
  return row?.token === runId
}

/**
 * Matches existing groups before projecting users, so enabling matching does not require a
 * directory rename. Each page is checked unlocked first; the organization lock is taken only for
 * the groups whose mapping no longer follows its name, a batch per transaction, and each is
 * matched again under it by the name it holds then: a rename that commits in between has already
 * matched the new name, and a group deleted meanwhile is skipped.
 */
async function reconcileExistingGroupNames(
  connection: { id: string; organizationId: string },
  runId: string
): Promise<boolean> {
  let cursor: string | undefined
  for (;;) {
    const [fresh] = await db
      .select({
        status: scimConnection.status,
        token: scimConnection.reconcileLockToken,
        settings: scimConnection.settings,
      })
      .from(scimConnection)
      .where(eq(scimConnection.id, connection.id))
      .limit(1)
    if (fresh?.status !== 'active' || fresh.token !== runId) return false
    if (!fresh.settings.autoMapPermissionGroupsByName) return true

    const groups = await listScimGroupsForReconcile(db, {
      connectionId: connection.id,
      afterOrderKey: cursor,
      limit: RECONCILE_PAGE_SIZE,
    })
    const stale: typeof groups = []
    for (const group of groups) {
      const current = await autoMapPermissionGroupByNameIsCurrent(db, {
        organizationId: connection.organizationId,
        scimGroupId: group.id,
        displayName: group.displayName,
      })
      if (!current) stale.push(group)
    }
    for (let start = 0; start < stale.length; start += PROJECTION_BATCH_SIZE) {
      const chunk = stale.slice(start, start + PROJECTION_BATCH_SIZE)
      const stopped = await db.transaction(async (tx) => {
        await acquireOrganizationMutationLock(tx, connection.organizationId)
        const [locked] = await tx
          .select({
            status: scimConnection.status,
            token: scimConnection.reconcileLockToken,
            settings: scimConnection.settings,
          })
          .from(scimConnection)
          .where(eq(scimConnection.id, connection.id))
          .limit(1)
        if (locked?.status !== 'active' || locked.token !== runId) return true
        if (!locked.settings.autoMapPermissionGroupsByName) return false
        const current = await tx
          .select({ id: scimGroup.id, displayName: scimGroup.displayName })
          .from(scimGroup)
          .where(
            and(
              eq(scimGroup.connectionId, connection.id),
              inArray(
                scimGroup.id,
                chunk.map((group) => group.id)
              )
            )
          )
        for (const group of current) {
          const mapped = await autoMapPermissionGroupByName(tx, {
            organizationId: connection.organizationId,
            scimGroupId: group.id,
            displayName: group.displayName,
          })
          if (mapped === 'mapped') {
            await settleMappedPermissionGroupsExplicit(tx, {
              organizationId: connection.organizationId,
              scimGroupId: group.id,
            })
          }
        }
        return false
      })
      if (stopped) return false
    }
    if (groups.length < RECONCILE_PAGE_SIZE) return true
    cursor = groups[groups.length - 1].orderKey
  }
}

/** Releases the lease; the watermark advances only when the pass finished, so a failed batch is retried next hour. */
async function releaseLease(
  connectionId: string,
  runId: string,
  completed: boolean
): Promise<void> {
  await db
    .update(scimConnection)
    .set({
      reconcileLockToken: null,
      reconcileLeaseAt: null,
      ...(completed ? { reconciledAt: new Date() } : {}),
    })
    .where(and(eq(scimConnection.id, connectionId), eq(scimConnection.reconcileLockToken, runId)))
}

/**
 * Connections whose last sweep is older than the interval, oldest first, whatever their status:
 * one switched off is still swept withdraw-only.
 */
async function findConnectionsDueForReconcile(limit: number): Promise<
  Array<{
    id: string
    organizationId: string
    settings: ScimConnectionSettings
  }>
> {
  const dueBefore = new Date(Date.now() - RECONCILE_INTERVAL_MS)
  return db
    .select({
      id: scimConnection.id,
      organizationId: scimConnection.organizationId,
      settings: scimConnection.settings,
    })
    .from(scimConnection)
    .where(or(isNull(scimConnection.reconciledAt), lt(scimConnection.reconciledAt, dueBefore)))
    .orderBy(sql`${scimConnection.reconciledAt} asc nulls first`)
    .limit(limit)
}

export async function reconcileConnection(connection: {
  id: string
  organizationId: string
  settings: ScimConnectionSettings
}): Promise<ScimReconcileReport | null> {
  /**
   * A switched-off connection or a lapsed organization grants nothing more, but everyone its
   * directory removed must still lose access, so it is swept withdraw-only.
   */
  const mode = await projectionModeFor(connection.id, connection.organizationId)

  const runId = generateId()
  if (!(await acquireLease(connection.id, runId))) return null

  const report: ScimReconcileReport = {
    connectionId: connection.id,
    reconciledUsers: 0,
    grantsAdded: 0,
    grantsRemoved: 0,
  }

  let completed = false
  try {
    /** Pruned before the pass, so a connection whose pass keeps failing still keeps its log bounded. */
    await pruneScimRequestLog(connection.id)
    if (
      mode === 'full' &&
      connection.settings.autoMapPermissionGroupsByName &&
      !(await reconcileExistingGroupNames(connection, runId))
    ) {
      return null
    }
    let cursor: string | undefined
    for (;;) {
      const page = await listScimUserIds(db, {
        connectionId: connection.id,
        ...(cursor ? { afterOrderKey: cursor } : {}),
        limit: RECONCILE_PAGE_SIZE,
      })
      if (page.length === 0) break
      if (!(await holdsLease(connection.id, runId))) {
        logger.warn('Directory reconciliation stopped: the lease was taken over', {
          connectionId: connection.id,
        })
        return null
      }

      /** Only users whose projection would change take the organization lock; in a quiet hour, none. */
      const drifted = await findUsersNeedingProjection({
        connectionId: connection.id,
        organizationId: connection.organizationId,
        scimUserIds: page.map((row) => row.id),
        mode,
      })
      const delta = await reconcileUsersProjectionInBatches({
        connectionId: connection.id,
        organizationId: connection.organizationId,
        scimUserIds: drifted,
        mode,
      })
      report.reconciledUsers += page.length
      report.grantsAdded += delta.added.length + delta.raised.length
      report.grantsRemoved += delta.removed.length
      cursor = page[page.length - 1].orderKey
    }

    completed = true
    if (report.grantsAdded > 0 || report.grantsRemoved > 0) {
      logger.warn('Directory reconciliation corrected drift', report)
    }
    return report
  } finally {
    await releaseLease(connection.id, runId, completed)
  }
}

export interface ScimReconcileSweep {
  connections: number
  reconciledUsers: number
  grantsAdded: number
  grantsRemoved: number
  /** Dead-lettered group-write projections put back in the queue. */
  deadLetters: { requeued: number }
}

export async function runScimReconcileSweep(maxConnections = 200): Promise<ScimReconcileSweep> {
  const deadLetters = await recoverDeadLetteredProjections().catch((error: unknown) => {
    logger.error('Recovering dead-lettered SCIM projections failed', { error })
    return { requeued: 0 }
  })
  const due = await findConnectionsDueForReconcile(maxConnections)
  const sweep: ScimReconcileSweep = {
    connections: 0,
    reconciledUsers: 0,
    grantsAdded: 0,
    grantsRemoved: 0,
    deadLetters,
  }

  for (const connection of due) {
    try {
      const report = await reconcileConnection(connection)
      if (!report) continue
      sweep.connections += 1
      sweep.reconciledUsers += report.reconciledUsers
      sweep.grantsAdded += report.grantsAdded
      sweep.grantsRemoved += report.grantsRemoved
    } catch (error) {
      /** One tenant's failure must not stop the sweep for the others. */
      logger.error('Directory reconciliation failed for a connection', {
        connectionId: connection.id,
        error,
      })
    }
  }

  return sweep
}
