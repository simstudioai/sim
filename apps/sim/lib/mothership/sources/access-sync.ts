import { db } from '@sim/db'
import {
  assistantSourceAccount,
  assistantSourceObservation,
  type AssistantSourceSyncState,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { describeError } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { randomInt } from '@sim/utils/random'
import { and, asc, count, eq, gt, inArray, isNull, lt, lte, min, ne, or, sql } from 'drizzle-orm'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import {
  accountStanding,
  clearObservations,
  IS_SAME_ACCOUNT,
  type SourceAccountRow,
  withdrawAccount,
} from '@/lib/mothership/sources/accounts'
import { isSourcesEnabled } from '@/lib/mothership/sources/availability'
import {
  enqueueSourceDelivery,
  EVIDENCE_LIFETIME_MS,
  isForgetPending,
} from '@/lib/mothership/sources/delivery'
import { dropObservations, recordNodes } from '@/lib/mothership/sources/items'
import { SOURCE_PROVIDERS, sourceProvider } from '@/lib/mothership/sources/providers'
import { openSourceSession } from '@/lib/mothership/sources/session'
import {
  sharesAllowance,
  SourceCallError,
  type SourceListing,
  type SourceProvider,
  type SourceSession,
} from '@/lib/mothership/sources/types'

const logger = createLogger('AssistantAccessSync')

const HOUR_MS = 60 * 60_000
const LEASE_MS = 10 * 60_000
/** How long one worker lists before it leaves the rest of a long listing to the next. */
const WORK_MS = 8 * 60_000
/** The longest wait for a provider that a worker sits out rather than ending. */
const MAX_WAIT_MS = 60_000
const RETRY_MS = HOUR_MS
const RECONNECT_CHECK_MS = 6 * HOUR_MS
/** The soonest a listing that held removals is tried again. */
const HELD_RETRY_MS = 30 * 60_000
/** How soon a paused account looks again whether what was found with it has been taken back. */
const FORGET_WAIT_MS = 5 * 60_000
/** Failures in a row before a listing starts over, and a connection refused is taken for revoked. */
const MAX_FAILURES = 3
/** Below this many items, losing most of them is ordinary. */
const GUARDED_ITEMS = 10
const COLLAPSE_SHARE = 0.5
/** The most one listing takes away; the next one takes the rest. */
const MAX_REMOVALS = 5_000
/** Twice this is the evidence's lifetime, so one listing can fail and the next still renews it. */
const MAX_SYNC_INTERVAL_MS = EVIDENCE_LIFETIME_MS / 2

/**
 * When an account is listed next. One that held what it did not find renewed none of its evidence,
 * so it is listed again while that evidence still counts, and what it reaches stays shown.
 */
function nextAfter(confirmedAt: Date | null, isRenewed: boolean): Date {
  const next = nextSync()
  if (isRenewed || !confirmedAt) return next
  const beforeExpiry = confirmedAt.getTime() + MAX_SYNC_INTERVAL_MS
  return new Date(Math.min(next.getTime(), Math.max(beforeExpiry, Date.now() + HELD_RETRY_MS)))
}

const nextSync = () =>
  new Date(Date.now() + MAX_SYNC_INTERVAL_MS / 2 + randomInt(0, MAX_SYNC_INTERVAL_MS / 2))

const account = assistantSourceAccount
/** The accounts that are listed: a paused one is listed again once its connection works. */
const LISTED = ['active', 'paused'] as const

const due = (now: Date) =>
  and(
    lte(account.nextSyncAt, now),
    inArray(account.status, LISTED),
    or(isNull(account.leaseExpiresAt), lt(account.leaseExpiresAt, now))
  )

/** Providers whose allowance an organization's accounts in one tenant share. */
const SHARED_TENANT_ALLOWANCE = Object.values(SOURCE_PROVIDERS).flatMap(({ key, budgets }) =>
  budgets.some(({ scope }) => scope === 'tenant') ? key : []
)

/**
 * The accounts to list next, with no more of one provider tenant's than `perTenant` where they share
 * its allowance: the rest would only hold up everyone else's while they wait for it. Accounts with
 * an allowance each are not held back.
 */
export async function listDueAccounts(limit: number, perTenant: number) {
  const ranked = db
    .select({
      id: account.id,
      nextSyncAt: account.nextSyncAt,
      rank: sql<number>`row_number() OVER (
        PARTITION BY ${account.organizationId}, ${account.provider},
          CASE WHEN ${inArray(account.provider, SHARED_TENANT_ALLOWANCE)}
            THEN split_part(${account.accountToken}, ':', 3) ELSE ${account.id} END
        ORDER BY ${account.nextSyncAt})`.as('rank'),
    })
    .from(account)
    .where(due(new Date()))
    .as('ranked')
  return db
    .select({ id: ranked.id, nextSyncAt: ranked.nextSyncAt })
    .from(ranked)
    .where(lte(ranked.rank, perTenant))
    .orderBy(asc(ranked.nextSyncAt))
    .limit(limit)
}

/** Within this much of its evidence running out, an account counts as close to it. */
const CLOSE_TO_LAPSING_MS = 6 * HOUR_MS

/**
 * Logs how close the accounts are to their evidence running out, past which what only they reach is
 * shown to nobody: how many still count, how many of those run out within
 * {@link CLOSE_TO_LAPSING_MS}, how many ran out, how many have not begun their first listing, and
 * the least time any that counts has left. One part-way through its first listing counts already,
 * though nothing vouches for it until that listing ends. One listed as often as it should be never
 * comes close.
 */
export async function reportFreshness(): Promise<void> {
  const now = Date.now()
  const lapsedBy = new Date(now - EVIDENCE_LIFETIME_MS)
  const isFresh = gt(account.confirmedAt, lapsedBy)
  const isClose = lte(account.confirmedAt, new Date(lapsedBy.getTime() + CLOSE_TO_LAPSING_MS))
  const [[counts], [stalest]] = await Promise.all([
    db
      .select({
        fresh: count(sql`CASE WHEN ${isFresh} THEN 1 END`),
        close: count(sql`CASE WHEN ${isFresh} AND ${isClose} THEN 1 END`),
        lapsed: count(sql`CASE WHEN ${lte(account.confirmedAt, lapsedBy)} THEN 1 END`),
        unconfirmed: count(sql`CASE WHEN ${isNull(account.confirmedAt)} THEN 1 END`),
      })
      .from(account)
      .where(eq(account.status, 'active')),
    db
      .select({ confirmedAt: min(account.confirmedAt) })
      .from(account)
      .where(and(eq(account.status, 'active'), isFresh)),
  ])
  const leastMs = stalest?.confirmedAt
    ? stalest.confirmedAt.getTime() + EVIDENCE_LIFETIME_MS - now
    : null
  logger.info('Account freshness', {
    ...counts,
    leastHoursLeft: leastMs === null ? null : Math.round(leastMs / (HOUR_MS / 10)) / 10,
  })
}

async function claimAccount(accountId: string): Promise<SourceAccountRow | undefined> {
  const now = new Date()
  const [claimed] = await db
    .update(account)
    .set({
      leaseToken: generateId(),
      leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
    })
    .where(and(eq(account.id, accountId), due(now)))
    .returning()
  return claimed
}

const held = (row: SourceAccountRow) =>
  and(eq(account.id, row.id), eq(account.leaseToken, row.leaseToken ?? ''))

/** Lets an account go until it is next due. Does nothing once another worker has it. */
async function release(
  row: SourceAccountRow,
  set: Partial<typeof account.$inferInsert>
): Promise<void> {
  await db
    .update(account)
    .set({ ...set, leaseToken: null, leaseExpiresAt: null })
    .where(held(row))
}

/**
 * Lets an account go before its listing is done. Evidence it will not renew in time no longer
 * counts, so what was found with it is taken back rather than kept where nothing vouches for it.
 */
async function leaveUnfinished(
  row: SourceAccountRow,
  set: Partial<typeof account.$inferInsert>
): Promise<void> {
  const [current] = await db
    .select({ confirmedAt: account.confirmedAt })
    .from(account)
    .where(held(row))
  if (!current) return
  const nextAt = set.nextSyncAt instanceof Date ? set.nextSyncAt.getTime() : Date.now()
  if (
    current.confirmedAt &&
    Math.max(Date.now(), nextAt) >= current.confirmedAt.getTime() + EVIDENCE_LIFETIME_MS
  ) {
    logger.warn('An account could not be listed again in time', {
      accountId: row.id,
      provider: row.provider,
    })
    await db.transaction((tx) => withdrawAccount(tx, row, 'paused', row.leaseToken))
  }
  await release(row, set)
}

/**
 * Lists everything one account can see, with its own connection, and records that it can: ids and
 * versions only. A listing too long for one worker is taken up by the next where it stopped.
 */
export async function syncAccountAccess(accountId: string, signal?: AbortSignal): Promise<void> {
  const row = await claimAccount(accountId)
  if (!row) return
  const provider = sourceProvider(row.provider)
  if (!provider || !(await isSourcesEnabled(row.organizationId)))
    return release(row, { nextSyncAt: nextSync() })
  const standing = await accountStanding(row)
  if (standing === 'withdrawn') {
    await db.transaction((tx) => withdrawAccount(tx, row, 'withdrawn', row.leaseToken))
    return release(row, {})
  }
  if (standing === 'disconnected') return disconnect(row)
  /**
   * What was found with a paused account is taken back first, so nothing listed now goes out
   * before its withdrawal has.
   */
  if (row.status === 'paused' && (await isForgetPending(row.organizationId, row.accountToken)))
    return release(row, { nextSyncAt: new Date(Date.now() + FORGET_WAIT_MS) })
  const stopAt = Date.now() + WORK_MS
  try {
    if (row.status === 'paused' && !(await clearObservations(row.id, stopAt)))
      return release(row, { nextSyncAt: new Date() })
    const finished = await withResourceOutboundScope({ organizationId: row.organizationId }, () =>
      listAccount(row, provider, stopAt, signal)
    )
    if (!finished) await leaveUnfinished(row, { nextSyncAt: new Date() })
  } catch (error) {
    signal?.throwIfAborted()
    const refusal = error instanceof SourceCallError ? error : undefined
    logger.warn('An account could not be listed', {
      accountId,
      provider: row.provider,
      ...(refusal ? { kind: refusal.kind, error: refusal.message } : describeError(error)),
    })
    if (refusal?.kind === 'rate_limited') {
      const nextSyncAt = new Date(Date.now() + (refusal.retryAfterMs ?? RETRY_MS))
      await leaveUnfinished(row, { nextSyncAt })
      /** Where accounts draw on one allowance, the others would be told the same. */
      if (sharesAllowance(provider))
        await holdOffSharing(row, nextSyncAt).catch((holding: unknown) =>
          logger.warn('Accounts sharing an allowance could not be held off', {
            accountId,
            ...describeError(holding),
          })
        )
      return
    }
    const failureCount = row.failureCount + 1
    if (refusal?.kind === 'unauthorized' && failureCount >= MAX_FAILURES) return disconnect(row)
    await leaveUnfinished(row, {
      failureCount,
      /** It resumes where it failed, until that has failed often enough to start over. */
      ...(failureCount % MAX_FAILURES === 0 && { syncState: null }),
      nextSyncAt: new Date(Date.now() + RETRY_MS),
    })
  }
}

/**
 * Holds off, until the provider may be asked again, the organization's other accounts at the same
 * provider and tenant, those no worker has now. One whose evidence would run out first stays due,
 * to be paused by its own try rather than wait with nothing to vouch for it. A connection that names
 * no tenant, as an Atlassian one, holds off all of the organization's at the provider.
 */
async function holdOffSharing(row: SourceAccountRow, until: Date): Promise<void> {
  const [kind, providerId, tenant] = row.accountToken.split(':')
  await db
    .update(account)
    .set({ nextSyncAt: until })
    .where(
      and(
        eq(account.organizationId, row.organizationId),
        eq(account.provider, row.provider),
        sql`starts_with(${account.accountToken}, ${`${kind}:${providerId}:${tenant}:`})`,
        ne(account.id, row.id),
        eq(account.status, 'active'),
        lt(account.nextSyncAt, until),
        or(
          isNull(account.confirmedAt),
          gt(account.confirmedAt, new Date(until.getTime() - EVIDENCE_LIFETIME_MS))
        ),
        or(isNull(account.leaseExpiresAt), lt(account.leaseExpiresAt, new Date()))
      )
    )
}

async function disconnect(row: SourceAccountRow): Promise<void> {
  if (row.status === 'active')
    await db.transaction((tx) => withdrawAccount(tx, row, 'paused', row.leaseToken))
  await release(row, { nextSyncAt: new Date(Date.now() + RECONNECT_CHECK_MS) })
}

/** One page, after any short wait the provider asks for. */
async function listPage(
  provider: SourceProvider,
  session: SourceSession,
  task: AssistantSourceSyncState['tasks'][number],
  stopAt: number,
  signal?: AbortSignal
): Promise<SourceListing> {
  for (;;) {
    try {
      return await provider.list(session, task)
    } catch (error) {
      if (!(error instanceof SourceCallError)) throw error
      if (error.kind === 'gone') {
        /** A place that closed since it was listed has nothing in it for this account. */
        if (task.parent) return { nodes: [] }
        /**
         * A site that refuses the account shows it nothing, and the rest of its sites are listed.
         * The listing is partial, so what it had there is not taken away on that alone.
         */
        if (task.tenant) return { nodes: [], partial: true }
      }
      const wait = error.retryAfterMs
      if (error.kind !== 'rate_limited' || !wait || wait > MAX_WAIT_MS) throw error
      if (Date.now() + wait > stopAt) throw error
      await interruptibleSleep(wait, signal)
    }
  }
}

/** False when the listing is not done, because time ran out or another worker has the account. */
async function listAccount(
  row: SourceAccountRow,
  provider: SourceProvider,
  stopAt: number,
  signal?: AbortSignal
): Promise<boolean> {
  const session = await openSourceSession(
    provider,
    { ...row, userId: row.userId ?? '', credentialId: row.credentialId ?? '' },
    signal
  )
  let state: AssistantSourceSyncState = row.syncState ?? {
    runId: generateId(),
    startedAt: new Date().toISOString(),
    partial: false,
    tasks: [{}],
  }
  while (state.tasks.length) {
    const [task, ...rest] = state.tasks
    const listing = await listPage(provider, session, task, stopAt, signal)
    state = {
      runId: state.runId,
      startedAt: state.startedAt,
      partial: state.partial || listing.partial === true,
      tasks: [...(listing.tasks ?? []), ...rest],
    }
    const kept = await db.transaction(async (tx) => {
      const [mine] = await tx
        .update(account)
        .set({
          status: 'active',
          syncState: state,
          confirmedAt: sql`coalesce(${account.confirmedAt}, ${sql.param(new Date(state.startedAt), account.confirmedAt)})`,
          leaseExpiresAt: new Date(Date.now() + LEASE_MS),
        })
        /**
         * The session's token was the connection's when it opened: reconnected as another account
         * since, what it lists is not this account's.
         */
        .where(and(held(row), inArray(account.status, LISTED), IS_SAME_ACCOUNT))
        .returning({ id: account.id })
      if (!mine) return false
      await recordNodes(
        tx,
        {
          organizationId: row.organizationId,
          provider,
          account: { id: row.id, runId: state.runId },
        },
        listing.nodes
      )
      return true
    })
    if (!kept || (state.tasks.length && Date.now() > stopAt)) return false
  }
  await finishListing(row, state)
  return true
}

/**
 * Ends a listing. What the account had and was not listed is taken from it, except where a provider
 * left results out, and where most of it seems gone: that waits until a second listing agrees.
 */
async function finishListing(
  row: SourceAccountRow,
  { runId, startedAt, partial }: AssistantSourceSyncState
): Promise<void> {
  await db.transaction(async (tx) => {
    const [mine] = await tx.select().from(account).where(held(row)).for('update')
    if (!mine || mine.status !== 'active') return
    const [{ seen, all }] = await tx
      .select({
        seen: count(sql`CASE WHEN ${assistantSourceObservation.runId} = ${runId} THEN 1 END`),
        all: count(),
      })
      .from(assistantSourceObservation)
      .where(eq(assistantSourceObservation.accountId, row.id))
    const missing = all - seen
    const collapsed =
      missing > 0 && (seen === 0 || (all >= GUARDED_ITEMS && seen < all * COLLAPSE_SHARE))
    /** What a partial listing left out stays only while older evidence for it still counts. */
    const isOld =
      mine.confirmedAt !== null && mine.confirmedAt.getTime() < Date.now() - MAX_SYNC_INTERVAL_MS
    const keepsLeftOut = partial && !isOld
    /**
     * However old the evidence, most of it going waits for a second listing: what both missed goes,
     * and what only the first found waits on the next.
     */
    const agreesWith = collapsed ? mine.heldRunId : null
    const awaitsAgreement = collapsed && !agreesWith
    const hold = missing > 0 && (keepsLeftOut || awaitsAgreement)
    const removed =
      hold || !missing
        ? 0
        : await dropObservations(tx, row.id, {
            notSeenIn: agreesWith ? [runId, agreesWith] : [runId],
            limit: MAX_REMOVALS,
          })
    const settled = removed === missing
    /** Removals too many for one listing go on in the next at once. */
    const isCut = !settled && removed === MAX_REMOVALS
    if (!settled && !isCut)
      logger.warn('Kept what a listing did not find', {
        accountId: row.id,
        provider: row.provider,
        partial,
        seen,
        previously: all,
        removed,
      })
    await tx
      .update(account)
      .set({
        syncState: null,
        failureCount: 0,
        nextSyncAt: isCut ? new Date() : nextAfter(mine.confirmedAt, settled),
        ...(settled && { confirmedAt: new Date(startedAt) }),
        /** What this listing missed and kept waits on the next, unless a partial one kept it. */
        heldRunId: settled || (hold && keepsLeftOut) ? null : runId,
        leaseToken: null,
        leaseExpiresAt: null,
      })
      .where(eq(account.id, row.id))
    await enqueueSourceDelivery(tx, {
      kind: 'places',
      accountId: row.id,
      runId,
      runStartedAt: startedAt,
      /**
       * Once this listing's removals are done, what the account is kept with is what it still has
       * on record, partial listing or not; settled, that is what this listing found.
       */
      ...(!hold && !isCut && { complete: true }),
      ...(settled && { settled: true }),
    })
  })
}
