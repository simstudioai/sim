import { db } from '@sim/db'
import { knowledgeBase, knowledgeConnector } from '@sim/db/schema'
import { and, eq, gt, inArray, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm'
import { type ResourceOwner, resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { resourceScopeCondition } from '@/lib/core/resource-scope.server'
import type { DbOrTx } from '@/lib/db/types'
import {
  CONNECTOR_SYNC_STALE_LOCK_TTL_MS,
  LEASE_PAGE_LOCK_TIMEOUT_MS,
  LEASE_PAGE_STATEMENT_TIMEOUT_MS,
  MEMBER_SYNC_STALE_LOCK_TTL_MS,
  SYNC_LOCK_HEARTBEAT_INTERVAL_MS,
} from '@/lib/knowledge/connectors/sync-limits'

/** A connector's content sync lease, or its members-mode sync lease. */
export type SyncLease = 'content' | 'member'

const SYNC_LEASES = {
  content: {
    at: knowledgeConnector.syncLockLeaseAt,
    staleAfterMs: CONNECTOR_SYNC_STALE_LOCK_TTL_MS,
  },
  member: {
    at: knowledgeConnector.memberSyncLockLeaseAt,
    staleAfterMs: MEMBER_SYNC_STALE_LOCK_TTL_MS,
  },
} as const

/** A lease last renewed at or before this is dead: its run stopped, and the scheduler reclaims it. */
export function staleSyncLeaseCutoff(lease: SyncLease, now: Date): Date {
  return new Date(now.getTime() - SYNC_LEASES[lease].staleAfterMs)
}

/**
 * When the lease was last renewed. The lease column is written only by taking the lock, queueing,
 * and the heartbeat; it is read through `COALESCE` with `updated_at` rather than backfilled,
 * because a plain `lease <= cutoff` is NULL-false and would never reclaim a row locked before the
 * column existed, or by a writer that takes the lock without opening a lease.
 */
function syncLeaseRenewedAt(lease: SyncLease): SQL {
  return sql`COALESCE(${SYNC_LEASES[lease].at}, ${knowledgeConnector.updatedAt})`
}

/** The lease was renewed after `staleCutoff`, so its run may still be going. */
export function syncLeaseIsLive(lease: SyncLease, staleCutoff: Date): SQL {
  return sql`${syncLeaseRenewedAt(lease)} > ${sql.param(staleCutoff, SYNC_LEASES[lease].at)}`
}

/** The lease was last renewed at or before `staleCutoff`, so its run is dead. */
export function syncLeaseIsStale(lease: SyncLease, staleCutoff: Date): SQL {
  return sql`${syncLeaseRenewedAt(lease)} <= ${sql.param(staleCutoff, SYNC_LEASES[lease].at)}`
}

/**
 * A live connector with a sync queued or running, content or members-mode, whose lease is not yet
 * stale. One whose lease went stale is dead, and the scheduler reclaims it.
 */
export function connectorSyncInFlightCondition(now: Date) {
  return and(
    isNull(knowledgeConnector.archivedAt),
    isNull(knowledgeConnector.deletedAt),
    or(
      and(
        inArray(knowledgeConnector.status, ['pending', 'syncing']),
        syncLeaseIsLive('content', staleSyncLeaseCutoff('content', now))
      ),
      and(
        eq(knowledgeConnector.accessMode, 'members'),
        inArray(knowledgeConnector.memberSyncStatus, ['pending', 'running']),
        syncLeaseIsLive('member', staleSyncLeaseCutoff('member', now))
      )
    )
  )
}

/** Why a sync claim refused: the base it was queued for is no longer where its billing was read. */
export const SYNC_CLAIM_BASE_MOVED_REASON = 'The knowledge base moved to another workspace'

/** The knowledge base a sync is queued for, and the owner its billing attribution was read for. */
export interface SyncClaimBase extends ResourceOwner {
  knowledgeBaseId: string
}

function syncClaimBaseCondition(base: SyncClaimBase) {
  return and(
    eq(knowledgeBase.id, base.knowledgeBaseId),
    isNull(knowledgeBase.deletedAt),
    resourceScopeCondition(knowledgeBase, resourceScopeFromOwner(base))
  )
}

/**
 * Locks a sync's knowledge base FOR SHARE, but only while it is still where the sync's billing
 * attribution was read; false once it is not. A move holds the base FOR UPDATE until it commits, so
 * a claim racing one waits, then finds the base gone and queues nothing that would run billed to
 * the old workspace, while a claim that lands first is what the move's busy check then sees. Taken
 * before the connector row, the order every sync write that locks both follows.
 */
export async function lockSyncClaimBase(
  tx: Pick<typeof db, 'select'>,
  base: SyncClaimBase
): Promise<boolean> {
  const [locked] = await tx
    .select({ id: knowledgeBase.id })
    .from(knowledgeBase)
    .where(syncClaimBaseCondition(base))
    .for('share')
  return locked !== undefined
}

/** Whether a sync's knowledge base is still where its billing attribution was read, unlocked. */
export async function isSyncClaimBaseInPlace(base: SyncClaimBase): Promise<boolean> {
  const [row] = await db
    .select({ id: knowledgeBase.id })
    .from(knowledgeBase)
    .where(syncClaimBaseCondition(base))
    .limit(1)
  return row !== undefined
}

/**
 * Raised when a run discovers mid-flight that it no longer holds its sync lock.
 *
 * Stops it doing hours of further work whose terminal write would be rejected,
 * and — more importantly — stops it writing documents concurrently with the
 * replacement run that took the lock.
 */
export class SyncLockLostException extends Error {
  constructor(connectorId: string) {
    super(`Sync lock for connector ${connectorId} was reclaimed during sync`)
    this.name = 'SyncLockLostException'
  }
}

/**
 * Matches the connector row only while this run still holds its sync lock.
 *
 * `status = 'syncing'` alone is not enough: it asserts that *a* run holds the
 * lock, not that *this* run does. Once the scheduler reclaims a stale lock and
 * dispatches a replacement, the replacement sets `syncing` again — so the
 * original run would match, overwrite the replacement's in-flight state and the
 * reclaim's bookkeeping, and then reject the replacement's own write as
 * superseded. The dead run wins and the live one loses, which is worse than the
 * unguarded last-write-wins it replaced.
 *
 * `syncLockToken` is written in the same CAS that takes the lock, so matching it
 * proves the lock is still this run's. `status` is kept alongside as defence in
 * depth and to cover a user pausing the connector mid-run.
 *
 * Guards every write a run makes to its own connector row: both terminal paths
 * and the mid-run heartbeat. The failure path needs it as much as the success
 * path — a reclaimed run's failure would double-increment a counter the sweep
 * already advanced and overwrite its backoff with a shorter one — and reusing it
 * for the heartbeat is what turns a beat into an ownership probe.
 */
export function stillHoldsSyncLock(connectorId: string, syncLockToken: string) {
  return and(holdsSyncLockToken(connectorId, syncLockToken), connectorIsLive())
}

/**
 * The archived/deleted/detached half of {@link stillHoldsSyncLock}, and the canonical test for a
 * connector that can still be synced or managed. A detached connector's documents stay readable
 * unless it is held restorable, so document visibility uses `connectorShowsDocuments` instead.
 */
export function connectorIsLive() {
  return and(
    isNull(knowledgeConnector.archivedAt),
    isNull(knowledgeConnector.deletedAt),
    isNull(knowledgeConnector.detachedAt)
  )
}

/**
 * A connector disconnected under a restore window, whether or not the window has passed: its
 * documents are hidden, and only a restore or the expiry may change it.
 */
export function connectorIsHeld() {
  return and(
    isNotNull(knowledgeConnector.restorableUntil),
    isNull(knowledgeConnector.archivedAt),
    isNull(knowledgeConnector.deletedAt)
  )
}

/** A held connector whose window is still open, so a restore can bring its documents back. */
export function connectorIsRestorable() {
  return and(connectorIsHeld(), gt(knowledgeConnector.restorableUntil, sql`now()`))
}

/**
 * Ownership only: this run still holds the lock, regardless of whether the
 * connector has since been archived or deleted.
 *
 * The heartbeat guards on this rather than on {@link stillHoldsSyncLock} so a
 * connector deleted mid-sync does not read as lock loss. It would otherwise
 * raise `SyncLockLostException` before `checkSyncTargetPresence` ever ran, skipping
 * the leftover-document cleanup that `ConnectorDeletedException` performs and
 * leaving the sync-log row `started` until the sweep mislabelled it. Deletion is
 * the liveness check's verdict to reach, not the heartbeat's.
 */
export function holdsSyncLockToken(connectorId: string, syncLockToken: string) {
  return and(
    eq(knowledgeConnector.id, connectorId),
    eq(knowledgeConnector.status, 'syncing'),
    eq(knowledgeConnector.syncLockToken, syncLockToken)
  )
}

/** Connector statuses a scheduler may start an automatic run from. */
export const RUNNABLE_CONNECTOR_STATUSES = ['active', 'error'] as const

/**
 * A terminal, unscheduled error. The lock is released alongside the status because
 * this write can land on a row a previous run left `syncing` — a run that may still
 * be alive. Flipping status without releasing the token left a row that was neither
 * locked nor reclaimable: the reaper only looks at `syncing` rows, and the old run's
 * terminal write could still match its own token and resurrect the schedule.
 * Releasing both makes the transition terminal.
 */
export function buildSyncUnscheduledUpdate(now: Date, errorMessage: string) {
  return {
    status: 'error' as const,
    lastSyncError: errorMessage,
    nextSyncAt: null,
    syncLockToken: null,
    syncLockLeaseAt: null,
    updatedAt: now,
  }
}

/**
 * The statuses a run may take the lock from.
 *
 * An allowlist rather than `ne(status, 'syncing')`, because the queue outlives
 * the decision to sync: a connector paused or disabled *after* its run was
 * queued still had a task in flight, and a bare not-syncing test let that task
 * lock the row and then write its own terminal status over the pause. This CAS
 * is the single point where a run decides to start, so it is where the refusal
 * belongs — the dispatch-side guards cannot see a status change that happens
 * after they ran.
 */
export const LOCKABLE_CONNECTOR_STATUSES = ['active', 'error', 'pending'] as const

/**
 * The connector row a run writes when it takes the sync lock.
 *
 * `syncLockToken` is set here, in the same statement as `status`, so ownership
 * and the lock are established atomically — a token written afterwards would
 * leave a window where a terminal write could not identify its own run.
 *
 * `syncLockLeaseAt` opens the lease at the same instant. It is deliberately not
 * `updatedAt`: the reaper reads the lease, and `updatedAt` moves on every
 * unrelated write to the row, so a config edit on a wedged connector used to
 * renew the lock it was meant to recover.
 */
export function buildSyncLockAcquisition(syncLogId: string, now: Date) {
  return {
    status: 'syncing' as const,
    syncLockToken: syncLogId,
    syncLockLeaseAt: now,
    updatedAt: now,
  }
}

/**
 * Whether a running sync is due to refresh its lock.
 *
 * Time-based rather than batch-count-based: batches vary hugely in cost, so an
 * every-N-batches beat would fire constantly on small documents and barely at
 * all on large ones — exactly the runs that need it.
 */
export function shouldHeartbeatSyncLock(
  nowMs: number,
  lastBeatMs: number,
  intervalMs: number = SYNC_LOCK_HEARTBEAT_INTERVAL_MS
): boolean {
  return nowMs - lastBeatMs >= intervalMs
}

/**
 * Extends the connector's lock lease to prove this run is still working, so the
 * scheduler's stale-lock reclaim does not treat a slow-but-live sync as dead.
 *
 * Writes `syncLockLeaseAt` alone and deliberately leaves `updatedAt` untouched:
 * a beat says nothing about the row's contents, and the two columns had to be
 * separated so an unrelated write could stop passing for a heartbeat.
 *
 * Guarded on the run's own lock, so it doubles as an ownership probe: a false
 * return means the lock was reclaimed and this run must stop rather than keep
 * writing alongside its replacement.
 */
async function writeSyncHeartbeat(
  condition: ReturnType<typeof holdsSyncLockToken>
): Promise<boolean> {
  const beat = await db
    .update(knowledgeConnector)
    .set({ syncLockLeaseAt: new Date() })
    .where(condition)
    .returning({ id: knowledgeConnector.id })

  return beat.length > 0
}

export async function heartbeatSyncLock(
  connectorId: string,
  syncLockToken: string
): Promise<boolean> {
  return writeSyncHeartbeat(holdsSyncLockToken(connectorId, syncLockToken))
}

/**
 * Extends the lease only while this run owns a live connector. Destructive
 * follow-up work uses this stricter probe immediately before dispatch so a run
 * reclaimed after its transaction cannot enqueue alongside its replacement.
 */
export async function heartbeatLiveSyncLock(
  connectorId: string,
  syncLockToken: string
): Promise<boolean> {
  return writeSyncHeartbeat(stillHoldsSyncLock(connectorId, syncLockToken))
}

/**
 * The lease a running sync holds on its connector row, as the sync stages see
 * it. The stages never build a lock predicate or a heartbeat themselves, so an
 * engine that leases a different column set supplies its own implementation
 * and the stages stay agnostic about which lock they run under.
 */
export interface SyncRunLease {
  /** Matches the connector row only while this run still owns a live connector. */
  stillHeld: () => ReturnType<typeof stillHoldsSyncLock>
  /**
   * Refreshes the lease if the interval has elapsed, and aborts the run if it
   * has been reclaimed. Called at the top of every unbounded loop in a sync —
   * the time gate makes each call nearly free, so placement only has to
   * guarantee that no unbounded phase runs without reaching one.
   */
  beatIfDue: () => Promise<void>
  /**
   * The stricter probe taken immediately before destructive dispatch: extends
   * the lease only while the connector is still live, and aborts otherwise.
   */
  beatLive: () => Promise<void>
}

/** The lease a document write proves before it lands, as the run that makes it holds it. */
export type SyncWriteLease = Pick<SyncRunLease, 'stillHeld'>

/**
 * Proves, inside the write's own transaction, that the run still owns the
 * connector. A heartbeat taken before the batch only says the lease was held
 * then; the hydration and storage work between it and the row write can
 * outlast the lease. The share lock keeps the scheduler's reclaim from landing
 * until this write commits, and a row that no longer matches aborts the write
 * instead of landing stale content over the replacement run's.
 */
export async function assertSyncLeaseHeldInTx(
  tx: Pick<typeof db, 'select'>,
  connectorId: string,
  lease: SyncWriteLease
): Promise<void> {
  const [held] = await tx
    .select({ id: knowledgeConnector.id })
    .from(knowledgeConnector)
    .where(lease.stillHeld())
    .for('share')
  if (!held) throw new SyncLockLostException(connectorId)
}

/**
 * Runs `write` as one connector-lease ACL page: a short transaction of its own whose first
 * statement sets its bounds, so a page that waits on a lock or runs long fails within them and
 * rolls back only itself. The `document` ACL trigger rewrites every filled search projection row of
 * the page's documents in the page's own statement, which is what the row-bounded paging of these
 * pages exists for. Every page that assigns a connector document's ACL runs here.
 */
export async function aclPageTransaction<T>(
  write: (tx: DbOrTx) => Promise<T>,
  executor: Pick<typeof db, 'transaction'> = db
): Promise<T> {
  return executor.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config('lock_timeout', ${`${LEASE_PAGE_LOCK_TIMEOUT_MS}ms`}, true), set_config('statement_timeout', ${`${LEASE_PAGE_STATEMENT_TIMEOUT_MS}ms`}, true)`
    )
    return write(tx)
  })
}

/** Runs one bounded page of writes in a short transaction of its own. */
export type LeaseTransaction = <T>(write: (tx: DbOrTx) => Promise<T>) => Promise<T>

/**
 * One {@link aclPageTransaction} per call that proves `lease` as its last statement, so a run
 * that lost its lease writes nothing further: the proof fails and the page rolls back. Proving it
 * last keeps the connector row unlocked while the page waits on document rows, which a processing
 * commit may hold for its whole write, and the share lock it then takes keeps the reclaim from
 * landing until the page commits. Without a lease the page is only bounded: callers outside a
 * sync run have no lease to prove.
 */
export function leaseTransaction(
  connectorId: string,
  lease?: SyncWriteLease,
  executor: Pick<typeof db, 'transaction'> = db
): LeaseTransaction {
  return (write) =>
    aclPageTransaction(async (tx) => {
      const written = await write(tx)
      if (lease) await assertSyncLeaseHeldInTx(tx, connectorId, lease)
      return written
    }, executor)
}

/**
 * The lease of the content sync engine, held through `syncLockToken`. The
 * heartbeat clock is seeded at lock acquisition, which opened `syncLockLeaseAt`.
 */
export function createContentSyncLease(connectorId: string, syncLogId: string): SyncRunLease {
  let lastHeartbeatAtMs = Date.now()
  return {
    stillHeld: () => stillHoldsSyncLock(connectorId, syncLogId),
    beatIfDue: async () => {
      if (!shouldHeartbeatSyncLock(Date.now(), lastHeartbeatAtMs)) return
      if (!(await heartbeatSyncLock(connectorId, syncLogId))) {
        throw new SyncLockLostException(connectorId)
      }
      lastHeartbeatAtMs = Date.now()
    },
    beatLive: async () => {
      if (!(await heartbeatLiveSyncLock(connectorId, syncLogId))) {
        throw new SyncLockLostException(connectorId)
      }
      lastHeartbeatAtMs = Date.now()
    },
  }
}

/**
 * The connector statuses a members-mode run may be queued from or take its
 * lease in. The same reasoning as {@link LOCKABLE_CONNECTOR_STATUSES}: the
 * queue outlives the decision to sync, so a connector paused after its member
 * run was dispatched still had a task in flight, and a lease CAS that ignored
 * `status` let that task crawl a paused connector. `pending` is absent because
 * the member lease never coexists with the content queue's entry.
 */
export const MEMBER_LOCKABLE_CONNECTOR_STATUSES = ['active', 'error'] as const

/**
 * Ownership only, for the members-mode lease: this run still holds the
 * member-sync lock, whether or not the connector is still live. The member
 * engine keeps its own lease columns so neither engine can ever misread the
 * other's; `kc_sync_lock_exclusive_check` guarantees they never coexist.
 */
export function holdsMemberSyncLockToken(connectorId: string, memberSyncLockToken: string) {
  return and(
    eq(knowledgeConnector.id, connectorId),
    eq(knowledgeConnector.memberSyncStatus, 'running'),
    eq(knowledgeConnector.memberSyncLockToken, memberSyncLockToken)
  )
}

/** Matches the connector row only while this members-mode run owns a live connector. */
export function stillHoldsMemberSyncLock(connectorId: string, memberSyncLockToken: string) {
  return and(holdsMemberSyncLockToken(connectorId, memberSyncLockToken), connectorIsLive())
}

async function writeMemberSyncHeartbeat(
  condition: ReturnType<typeof holdsMemberSyncLockToken>
): Promise<boolean> {
  const beat = await db
    .update(knowledgeConnector)
    .set({ memberSyncLockLeaseAt: new Date() })
    .where(condition)
    .returning({ id: knowledgeConnector.id })

  return beat.length > 0
}

/**
 * The lease of the members-mode engine, held through `memberSyncLockToken`.
 * Same shape and same guarantees as {@link createContentSyncLease}, over the
 * member columns.
 */
export function createMemberSyncLease(connectorId: string, runId: string): SyncRunLease {
  let lastHeartbeatAtMs = Date.now()
  return {
    stillHeld: () => stillHoldsMemberSyncLock(connectorId, runId),
    beatIfDue: async () => {
      if (!shouldHeartbeatSyncLock(Date.now(), lastHeartbeatAtMs)) return
      if (!(await writeMemberSyncHeartbeat(holdsMemberSyncLockToken(connectorId, runId)))) {
        throw new SyncLockLostException(connectorId)
      }
      lastHeartbeatAtMs = Date.now()
    },
    beatLive: async () => {
      if (!(await writeMemberSyncHeartbeat(stillHoldsMemberSyncLock(connectorId, runId)))) {
        throw new SyncLockLostException(connectorId)
      }
      lastHeartbeatAtMs = Date.now()
    },
  }
}
