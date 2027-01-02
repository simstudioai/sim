import { db, isPrimaryPoolClient } from '@sim/db'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateShortId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import { randomInt } from '@sim/utils/random'
import type Redis from 'ioredis'
import { LRUCache } from 'lru-cache'
import { USAGE_LEDGER_STATEMENT_TIMEOUT_MS } from '@/lib/billing/constants'
import {
  LONGEST_PREFIX_RETAIN_MS,
  payerPrefixEpochKey,
  PREFIX_CUTOFF_LAG_MS,
  readyRedisClient,
  SHARED_KEY_VERSION,
  SHARED_PREFIX_EPOCH_KEY,
  SHARED_READ_TIMEOUT_MS,
} from '@/lib/billing/core/reporting-usage-epoch'
import {
  type BillingEntity,
  getBillingPeriodUsageCost,
  getBillingPeriodUsageCostByUser,
  type UsageQueryPeriod,
} from '@/lib/billing/core/usage-log'
import { toDecimal, toNumber } from '@/lib/billing/utils/decimal'
import { releaseLock } from '@/lib/core/config/redis'
import { withinDeadline } from '@/lib/core/utils/deadline'
import type { DbClient } from '@/lib/db/types'

const logger = createLogger('ReportingUsageCache')

/**
 * How long a reporting-window usage sum is served before it is summed again.
 *
 * A reporting window is an enterprise contract period, up to a year long, so its sum scans every
 * ledger row the payer wrote in that year, and the soft gates below re-ran it once per billable
 * event. The ledger only grows within a window (rows are inserted at a cost above zero, and the
 * one update is a monotonic top-up), so a served sum is never above the true one: it omits at
 * most the usage written since it was read. That is the safe direction for every reader here —
 * an admission gate lets a payer run on for at most this long past their limit, and a sum at or
 * above the limit is a refusal the true sum would also give. Thirty seconds keeps that overrun
 * small against a year-long allowance while turning a per-event scan into one per window.
 *
 * A sum is held both in Redis, shared by every process, and in each process that reads it. It
 * reflects the ledger as of the moment its sum began, and its Redis expiry is anchored to that
 * moment, so it is served from Redis for at most max(this TTL + jitter, the sum's duration +
 * {@link MIN_SHARED_TTL_MS}) after it began (plus any reconnect delay for a resent write), plus
 * up to this TTL again in the reading process.
 *
 * While Redis is ready, a sum is built from a shared {@link LedgerPrefix} plus the rows since its
 * cutoff, which adds the prefix's own lag on top of this one; see {@link PREFIX_REFRESH_AFTER_MS}.
 */
export const REPORTING_USAGE_CACHE_TTL_MS = 30_000

/** Redis expiry is jittered by up to this much, so payers summed together do not expire together. */
const SHARED_TTL_JITTER_MS = 5_000

/**
 * The shortest time a sum is kept in Redis. A sum that ran longer than the TTL would otherwise
 * expire on arrival, and under the database pressure that makes sums slow, every process would
 * then run the same slow sum again. Five seconds shares it with the processes waiting on it while
 * adding little staleness next to the time the sum itself took.
 */
const MIN_SHARED_TTL_MS = 5_000

/** A usage window known to be an enterprise reporting window — the only kind this cache serves. */
type ReportingQueryPeriod = UsageQueryPeriod & { source: 'reporting' }

function sharedReportingUsageKey(key: string): string {
  return `usage:reporting:${SHARED_KEY_VERSION}:${key}`
}

/**
 * How long after it was read a prefix is summed again, by one process. Until then a refill sums
 * only the rows since the cutoff, so a payer's year-long scan runs about once per this interval
 * instead of once per {@link REPORTING_USAGE_CACHE_TTL_MS} in every process that misses.
 *
 * The prefix freezes the rows before its cutoff, and the ledger only grows (see
 * {@link REPORTING_USAGE_CACHE_TTL_MS}), so prefix plus tail never exceeds the true sum. A
 * top-up to a row old enough to sit in a prefix — a long-running cumulative charge — marks the
 * payer's prefixes topped up once it commits (`markPayerPrefixesToppedUp`). A topped-up prefix
 * is still a lower bound, so it keeps being served, and is summed again once the last refresh
 * finished {@link TOPPED_UP_PREFIX_REFRESH_AFTER_MS} ago, on top of the lag the cached sums add.
 * What a prefix still omits until it is summed again is a row whose transaction outlived
 * {@link PREFIX_CUTOFF_LAG_MS}. While a payer is being read that takes about this interval; after
 * an idle gap, or while refreshes fail, the stored prefix is older, up to its shape's `retainMs`.
 * Deleting a user unlinks their rows rather than removing them, so no write lowers a payer's
 * ledger; it still discards every prefix through `invalidateReportingUsagePrefixes`, since a
 * per-member prefix counts those rows under the user, and if that fails they stay counted there
 * just as long.
 */
const PREFIX_REFRESH_AFTER_MS = 3 * 60_000

/**
 * How long after its last refresh finished a topped-up prefix is summed again. A long-running
 * charge marks the payer every few seconds, so refreshing on each mark would rescan the window
 * back to back; this leaves this interval between one topped-up refresh's end and the next one's
 * start, per payer, window and shape, however long each scan takes. A top-up then lags by at most
 * this interval plus two sums: the one running when it lands, and the next.
 */
const TOPPED_UP_PREFIX_REFRESH_AFTER_MS = REPORTING_USAGE_CACHE_TTL_MS

/**
 * The refresh lease is held for as long as one ledger sum may run, so a second process starts
 * the same sum only once the first has certainly ended, and a holder that died frees it then.
 * Nothing tells a stranded lease from a live one, and nothing needs to: while it is held, every
 * other reader serves the stored prefix or, with none, sums the whole window. Its holder
 * releases it once the new prefix is stored, so a prefix discarded by a global epoch bump right
 * after is refreshed by the next read rather than leaving every reader summing the whole window.
 */
const PREFIX_LEASE_MS = USAGE_LEDGER_STATEMENT_TIMEOUT_MS

/** The global and payer prefix epochs current when a prefix was summed; `''` while unset. */
interface PrefixEpochs {
  epoch: string
  payerEpoch: string
}

/**
 * The window's usage before `cutoff`, as one process summed it under the epochs it read first.
 * Stored in Redis as `<epoch>:<payer epoch>:<cutoff ms>:<encoded value>`, keyed like the full sum,
 * so it only ever serves that payer's same window, and only while the global epoch is current.
 */
interface LedgerPrefix<V> extends PrefixEpochs {
  cutoff: number
  value: V
}

/**
 * A prefix read back from Redis. `refreshEarly` when the payer's epoch moved since it was
 * summed — a top-up has raised a row it holds, so it is a lower bound — and its last refresh
 * finished at least {@link TOPPED_UP_PREFIX_REFRESH_AFTER_MS} ago, or left no record of when.
 */
interface StoredPrefix<V> extends Omit<LedgerPrefix<V>, keyof PrefixEpochs> {
  refreshEarly: boolean
}

/**
 * What a stored prefix holds and how long it lives. Every shape shares the epochs, the lease
 * rules and the cutoff lag; it differs only in its value and how often its readers come back.
 */
interface PrefixShape<V> {
  /** Prepended to the prefix's Redis key names; empty for the total, whose keys predate shapes. */
  keyPrefix: string
  /** How long after its cutoff a stored prefix is summed again by the next reader. */
  refreshAfterMs: number
  /**
   * How long a stored prefix is served while none replaces it; never past
   * {@link LONGEST_PREFIX_RETAIN_MS}.
   */
  retainMs: number
  /**
   * Whether the reader that takes the lease serves the stale stored prefix while the new one is
   * summed in the background, rather than waiting for it. Set for a display, which cannot wait a
   * whole window's scan; left off for the gate, whose reader may be a short-lived process that
   * would exit while the sum is still running.
   */
  refreshInBackground: boolean
  encode(value: V): string
  decode(text: string): V | undefined
  /** Sums the payer's window ending at the cutoff, under the ledger's own statement bound. */
  sumBefore(entity: BillingEntity, period: ReportingQueryPeriod): Promise<V>
  /**
   * The prefix sums this process holds the lease for, by window, while they run, for a shape
   * whose readers are not already coalesced: a same-process reader that finds none stored and
   * would sum the whole window anyway waits on it instead, while the global epoch it was summed
   * under is still current: like a stored prefix, one the payer topped up since is a lower bound.
   */
  pending?: LRUCache<string, PendingPrefix<V>>
}

function sharedPrefixKey(key: string, keyPrefix: string): string {
  return `usage:reporting:${SHARED_KEY_VERSION}:${keyPrefix}prefix:${key}`
}

/**
 * When the window's last prefix refresh finished, in ms, kept beside the prefix rather than in it
 * so the stored prefix's format stays the one every deployed reader parses.
 */
function sharedPrefixRefreshedKey(key: string, keyPrefix: string): string {
  return `usage:reporting:${SHARED_KEY_VERSION}:${keyPrefix}prefix-refreshed:${key}`
}

function sharedPrefixLeaseKey(key: string, keyPrefix: string): string {
  return `usage:reporting:${SHARED_KEY_VERSION}:${keyPrefix}prefix-lease:${key}`
}

function isStoredCost(cost: unknown): cost is number {
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0
}

/** A stored cost, or `undefined` unless it is a non-negative number. */
function parseStoredCost(text: string): number | undefined {
  const cost = Number(text)
  return text.trim() !== '' && isStoredCost(cost) ? cost : undefined
}

/**
 * A sum another process stored, or `undefined` when there is none to use. Redis being not
 * ready, slow, or failing, and a value that is not a non-negative number, are all misses:
 * the caller sums the ledger, so the cache can cost a read its latency but never its answer.
 */
async function readSharedReportingUsageCost(key: string): Promise<number | undefined> {
  try {
    const redis = readyRedisClient()
    if (!redis) return undefined
    const stored = await withinDeadline(
      () => redis.get(sharedReportingUsageKey(key)),
      Date.now() + SHARED_READ_TIMEOUT_MS
    )
    if (stored === null) return undefined
    const cost = parseStoredCost(stored)
    if (cost !== undefined) return cost
    logger.warn('Discarding unreadable shared reporting usage', { key })
  } catch (error) {
    logger.warn('Shared reporting usage read failed; summing the ledger', {
      error: getErrorMessage(error),
    })
  }
  return undefined
}

function warnSharedWriteFailed(error: unknown): void {
  logger.warn('Shared reporting usage write failed', { error: getErrorMessage(error) })
}

/**
 * Fire-and-forget: a read never waits on, or fails because of, the shared write. The expiry is
 * anchored to when the sum began: the remaining lifetime is computed here and written with `PX`,
 * which every Redis version accepts, floored at {@link MIN_SHARED_TTL_MS}. A write the client
 * resends after a reconnect re-applies that same relative lifetime from the resend, so it can
 * extend the expiry by at most the reconnect delay. The write only lands when no sum is stored
 * (`NX`), so an older sum can never replace a fresher one or extend its expiry.
 */
function writeSharedReportingUsageCost(key: string, cost: number, sumStartedAt: number): void {
  try {
    const redis = readyRedisClient()
    if (!redis) return
    const remainingMs =
      sumStartedAt + REPORTING_USAGE_CACHE_TTL_MS + randomInt(0, SHARED_TTL_JITTER_MS) - Date.now()
    redis
      .set(
        sharedReportingUsageKey(key),
        String(cost),
        'PX',
        Math.max(remainingMs, MIN_SHARED_TTL_MS),
        'NX'
      )
      .catch(warnSharedWriteFailed)
  } catch (error) {
    warnSharedWriteFailed(error)
  }
}

/**
 * The sum from Redis when another process stored one, else the ledger's exact sum, stored for
 * the others. Trigger.dev runs each task in a fresh process, so the in-process cache alone is
 * always cold there; the shared value is what spares those runs the scan.
 */
async function sumReportingUsageCost(
  key: string,
  entity: BillingEntity,
  period: ReportingQueryPeriod
): Promise<number> {
  const shared = await readSharedReportingUsageCost(key)
  if (shared !== undefined) return shared
  const sumStartedAt = Date.now()
  const prefix = await resolveLedgerPrefix(key, entity, period, TOTAL_USAGE_PREFIX)
  const [prefixCost, tailCost] = await Promise.all([
    prefix?.value ?? 0,
    getBillingPeriodUsageCost(
      entity,
      prefix ? { ...period, start: new Date(prefix.cutoff) } : period
    ),
  ])
  const cost = prefixCost + tailCost
  writeSharedReportingUsageCost(key, cost, sumStartedAt)
  return cost
}

interface StoredPrefixState<V> {
  /** The epochs current now, which a prefix summed by this read is stored under. */
  epochs: PrefixEpochs
  /** The stored prefix, when there is one for this window under the current global epoch. */
  prefix: StoredPrefix<V> | null
}

/**
 * The stored prefix and the current epochs in one round trip, or `undefined` when Redis did not
 * answer in time or failed, which ends the prefix path for this read. A prefix summed under an
 * earlier global epoch, or that does not fit this window, is no prefix: a deletion may have
 * lowered the ledger below it. One summed under an earlier payer epoch is served as topped up,
 * since a top-up only raises the rows it holds.
 */
async function readStoredPrefix<V>(
  redis: Redis,
  key: string,
  entity: BillingEntity,
  period: ReportingQueryPeriod,
  shape: PrefixShape<V>
): Promise<StoredPrefixState<V> | undefined> {
  try {
    const [stored, epoch, payerEpoch, refreshedText] = await withinDeadline(
      () =>
        redis.mget(
          sharedPrefixKey(key, shape.keyPrefix),
          SHARED_PREFIX_EPOCH_KEY,
          payerPrefixEpochKey(entity),
          sharedPrefixRefreshedKey(key, shape.keyPrefix)
        ),
      Date.now() + SHARED_READ_TIMEOUT_MS
    )
    const epochs: PrefixEpochs = { epoch: epoch ?? '', payerEpoch: payerEpoch ?? '' }
    if (!stored) return { epochs, prefix: null }
    const [storedEpoch, storedPayerEpoch, cutoffText = '', ...valueFields] = stored.split(':')
    const cutoff = Number(cutoffText)
    const value = shape.decode(valueFields.join(':'))
    if (
      Number.isSafeInteger(cutoff) &&
      cutoff > period.start.getTime() &&
      cutoff < period.end.getTime() &&
      value !== undefined
    ) {
      if (storedEpoch !== epochs.epoch) return { epochs, prefix: null }
      const refreshedRecently =
        Date.now() - Number(refreshedText) < TOPPED_UP_PREFIX_REFRESH_AFTER_MS
      const refreshEarly = storedPayerEpoch !== epochs.payerEpoch && !refreshedRecently
      return { epochs, prefix: { cutoff, value, refreshEarly } }
    }
    logger.warn('Discarding unreadable shared reporting usage prefix', { key })
    return { epochs, prefix: null }
  } catch (error) {
    logger.warn('Shared reporting usage prefix read failed; summing the ledger', {
      error: getErrorMessage(error),
    })
    return undefined
  }
}

/**
 * This process's token for the refresh lease, or `null` when it did not take it. A refresh that
 * fails keeps the lease until expiry, as a backoff. A lease whose `SET` failed or timed out may
 * still have landed, held by nobody, for {@link PREFIX_LEASE_MS}. Not `acquireLock`, which
 * issues on a client that is not ready and has no read deadline.
 */
async function acquirePrefixLease(
  redis: Redis,
  key: string,
  keyPrefix: string
): Promise<string | null> {
  const token = generateShortId()
  try {
    const result = await withinDeadline(
      () => redis.set(sharedPrefixLeaseKey(key, keyPrefix), token, 'PX', PREFIX_LEASE_MS, 'NX'),
      Date.now() + SHARED_READ_TIMEOUT_MS
    )
    return result === 'OK' ? token : null
  } catch (error) {
    logger.warn('Shared reporting usage prefix lease failed', {
      error: getErrorMessage(error),
    })
    return null
  }
}

/**
 * Fire-and-forget, and only on a ready client, like {@link writeSharedReportingUsageCost}. A
 * plain `SET` replaces the stored prefix: every prefix is a lower bound for its own cutoff, so
 * two refreshes racing can leave either one, and the tail always resumes from the cutoff stored
 * with it. Beside it goes the time the refresh finished, which holds off the next refresh of a
 * topped-up prefix for {@link TOPPED_UP_PREFIX_REFRESH_AFTER_MS} however long this sum ran. Once
 * the prefix lands, the lease is released only while it still holds `lease`, so one that expired
 * and was taken by another process is left to that process.
 */
function writeStoredPrefix<V>(
  key: string,
  prefix: LedgerPrefix<V>,
  lease: string,
  shape: PrefixShape<V>
): void {
  try {
    const redis = readyRedisClient()
    if (!redis) return
    const refreshedAt = Date.now()
    redis
      .set(
        sharedPrefixKey(key, shape.keyPrefix),
        `${prefix.epoch}:${prefix.payerEpoch}:${prefix.cutoff}:${shape.encode(prefix.value)}`,
        'PX',
        prefix.cutoff + PREFIX_CUTOFF_LAG_MS + shape.retainMs - refreshedAt
      )
      .then(() => releaseLock(sharedPrefixLeaseKey(key, shape.keyPrefix), lease))
      .catch(warnSharedWriteFailed)
    redis
      .set(
        sharedPrefixRefreshedKey(key, shape.keyPrefix),
        String(refreshedAt),
        'PX',
        TOPPED_UP_PREFIX_REFRESH_AFTER_MS
      )
      .catch(warnSharedWriteFailed)
  } catch (error) {
    warnSharedWriteFailed(error)
  }
}

/** A prefix to add the tail to; `value` is still pending while this read sums it. */
interface ResolvedPrefix<V> {
  cutoff: number
  value: V | Promise<V>
}

/** A prefix sum still running, with the global epoch it is summed under. */
interface PendingPrefix<V> extends ResolvedPrefix<V> {
  epoch: string
}

/**
 * The window's usage before a recent cutoff, shared across processes, or `undefined` to sum the
 * whole window: Redis is not ready or failing, the window does not span the cutoff, or no
 * prefix is stored and another process holds the lease. A fresh stored prefix is served as is,
 * and so is a topped-up one refreshed less than {@link TOPPED_UP_PREFIX_REFRESH_AFTER_MS} ago.
 * Otherwise the process that takes the lease sums a new prefix, and the rest serve the stored one
 * while it does; the lease holder waits for it alongside its tail, unless the shape refreshes in
 * the background and a stored prefix can be served meanwhile. A reader that sums less than the
 * whole window itself (`awaitWholeWindow` off) never waits on a new prefix: with none stored, it
 * starts the sum in the background, if it takes the lease, and sums its own share exactly.
 */
async function resolveLedgerPrefix<V>(
  key: string,
  entity: BillingEntity,
  period: ReportingQueryPeriod,
  shape: PrefixShape<V>,
  awaitWholeWindow = true
): Promise<ResolvedPrefix<V> | undefined> {
  let redis: Redis | null
  try {
    redis = readyRedisClient()
  } catch {
    return undefined
  }
  if (!redis) return undefined
  const cutoff = Date.now() - PREFIX_CUTOFF_LAG_MS
  if (cutoff <= period.start.getTime() || cutoff >= period.end.getTime()) return undefined

  const state = await readStoredPrefix(redis, key, entity, period, shape)
  if (!state) return undefined
  const { epochs, prefix: stored } = state
  if (stored && !stored.refreshEarly && cutoff - stored.cutoff < shape.refreshAfterMs) return stored

  const lease = await acquirePrefixLease(redis, key, shape.keyPrefix)
  if (lease) {
    const value = shape.sumBefore(entity, { ...period, end: new Date(cutoff) }).then((summed) => {
      writeStoredPrefix(key, { ...epochs, cutoff, value: summed }, lease, shape)
      return summed
    })
    const inBackground = shape.refreshInBackground && (stored !== null || !awaitWholeWindow)
    if (inBackground) {
      value.catch((error) =>
        logger.warn('Shared reporting usage prefix refresh failed', {
          error: getErrorMessage(error),
        })
      )
    }
    if (!stored) trackPendingPrefix(shape, key, { epoch: epochs.epoch, cutoff, value })
    return inBackground ? (stored ?? undefined) : { cutoff, value }
  }
  if (stored || !awaitWholeWindow) return stored ?? undefined
  const pending = shape.pending?.get(key)
  return pending?.epoch === epochs.epoch ? pending : undefined
}

/** Records a prefix sum this process runs, until it settles, for same-process readers to join. */
function trackPendingPrefix<V>(shape: PrefixShape<V>, key: string, pending: PendingPrefix<V>) {
  const { pending: running } = shape
  if (!running) return
  running.set(key, pending)
  Promise.resolve(pending.value)
    .finally(() => {
      if (running.get(key) === pending) running.delete(key)
    })
    .catch(() => undefined)
}

/**
 * The payer's whole-window usage: one cost, for the gate and every reader of the total. It is kept
 * as long as a prefix may be, so processes reading together after an idle gap share one refresh
 * while the rest add a longer tail, rather than each summing the window. The process that takes
 * the lease waits for its sum, so a short-lived one does not exit while it is still running.
 */
const TOTAL_USAGE_PREFIX: PrefixShape<number> = {
  keyPrefix: '',
  refreshAfterMs: PREFIX_REFRESH_AFTER_MS,
  retainMs: LONGEST_PREFIX_RETAIN_MS,
  refreshInBackground: false,
  encode: String,
  decode: parseStoredCost,
  sumBefore: (entity, period) => getBillingPeriodUsageCost(entity, period),
}

/**
 * How long after its cutoff a payer's per-member usage prefix is summed again. A display reads
 * the rows since the cutoff on every view, so this bounds that tail, not the figures' lag; the
 * refresh runs in the background while the stored prefix is served.
 */
const MEMBER_PREFIX_REFRESH_AFTER_MS = 10 * 60_000

/** A per-member prefix as stored: a JSON object of user id to non-negative cost. */
function decodeMemberUsage(text: string): Map<string, number> | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isRecordLike(parsed)) return undefined
    const usage = new Map<string, number>()
    for (const [userId, cost] of Object.entries(parsed)) {
      if (!isStoredCost(cost)) return undefined
      usage.set(userId, cost)
    }
    return usage
  } catch {
    return undefined
  }
}

/**
 * Each member's whole-window usage, for billing displays (a member page, a member's detail and
 * the member-limit counts) and for a capped member's admission check. Displays come back hours
 * apart, and neither a view nor a run can wait on a window's scan, so the prefix outlives the
 * gaps between them and a stale one is served while it refreshes.
 */
const MEMBER_USAGE_PREFIX: PrefixShape<Map<string, number>> = {
  keyPrefix: 'member-',
  refreshAfterMs: MEMBER_PREFIX_REFRESH_AFTER_MS,
  retainMs: LONGEST_PREFIX_RETAIN_MS,
  refreshInBackground: true,
  encode: (usage) => JSON.stringify(Object.fromEntries(usage)),
  decode: decodeMemberUsage,
  sumBefore: (entity, period) => getBillingPeriodUsageCostByUser(entity, period),
  pending: new LRUCache({ max: 1_000 }),
}

/**
 * Sums held by this process, one per payer and window, in front of the shared Redis value. Every
 * key is an enterprise payer's current window, a few dozen bytes each, so the ceiling sits far
 * above any process's working set and only backstops memory; an eviction inside the TTL costs
 * one extra read.
 *
 * `fetchMethod` coalesces concurrent misses onto one read. A rejected sum is evicted rather than
 * stored (`noDeleteOnFetchRejection` and `allowStaleOnFetchRejection` stay off), so every caller
 * of that read sees the error it would have seen uncached and the next call sums again. There is
 * no settle deadline: the sum runs under the ledger's own `statement_timeout`, so the database
 * ends a slow one. There is deliberately no invalidator either — usage is written by execution
 * workers in other processes, so the TTL is the real bound. Concurrent misses in different
 * processes each sum the short tail; only the prefix refresh is leased to one of them.
 */
const reportingUsageCache = new LRUCache<
  string,
  number,
  { entity: BillingEntity; period: ReportingQueryPeriod }
>({
  max: 1_000,
  ttl: REPORTING_USAGE_CACHE_TTL_MS,
  fetchMethod: (key, _stale, { context }) =>
    sumReportingUsageCost(key, context.entity, context.period),
})

/**
 * The key names the period's source as well as its bounds, so a sum can only ever be shared
 * with a read of the same kind of window, even if another source someday reaches this cache.
 */
function reportingUsageKey(entity: BillingEntity, period: ReportingQueryPeriod): string {
  return `${entity.type}:${entity.id}:${period.source}:${period.start.toISOString()}:${period.end.toISOString()}`
}

function isReportingPeriod(period: UsageQueryPeriod): period is ReportingQueryPeriod {
  return period.source === 'reporting'
}

async function readCachedReportingUsageCost(
  entity: BillingEntity,
  period: ReportingQueryPeriod
): Promise<number> {
  const cost = await reportingUsageCache.fetch(reportingUsageKey(entity, period), {
    context: { entity, period },
  })
  return cost !== undefined ? cost : getBillingPeriodUsageCost(entity, period)
}

/**
 * Period usage for a soft reader: an admission check, a display, or a level-triggered
 * notification that tolerates the cache's bounded under-count. Enterprise reporting windows are
 * served from the shared cache, within the lag {@link REPORTING_USAGE_CACHE_TTL_MS} and
 * {@link PREFIX_REFRESH_AFTER_MS} describe, since their year-long sum is the expensive one; every
 * other period is summed exactly. A read on a caller's own executor (a transaction or a replica)
 * keeps its own snapshot and is never shared.
 * Never use it for invoicing, cycle close, an edge-triggered decision, or a read that must see its
 * own write.
 */
export function readSoftGateUsageCost(
  entity: BillingEntity,
  period: UsageQueryPeriod,
  executor: DbClient = db
): Promise<number> {
  if (isReportingPeriod(period) && isPrimaryPoolClient(executor)) {
    return readCachedReportingUsageCost(entity, period)
  }
  return getBillingPeriodUsageCost(entity, period, undefined, executor)
}

/**
 * Each user's period usage for a billing display or a member's credit-limit check, for `userIds`
 * or for every user with usage in the period. An enterprise reporting window read on the primary
 * pool is a stored per-member prefix plus the rows since its cutoff, tolerating the same bounded
 * under-count as {@link readSoftGateUsageCost}, or the whole window summed exactly while Redis is
 * unavailable or no prefix is stored. Any other period, or a read on another executor (a replica
 * or a transaction, which keeps its own snapshot), sums the ledger exactly on `executor`. A read
 * of some users never waits on a new prefix; a read of every user may, so its caller bounds the
 * wait. `budgetMs` bounds this read's own sums, while a prefix sum keeps the ledger's full bound
 * and is stored for the next read.
 */
export async function readSoftMemberUsage(
  entity: BillingEntity,
  period: UsageQueryPeriod,
  userIds?: readonly string[],
  budgetMs?: number,
  executor: DbClient = db
): Promise<Map<string, number>> {
  if (userIds?.length === 0) return new Map()
  if (!isReportingPeriod(period) || !isPrimaryPoolClient(executor)) {
    return getBillingPeriodUsageCostByUser(entity, period, undefined, executor, userIds, budgetMs)
  }
  const prefix = await resolveLedgerPrefix(
    reportingUsageKey(entity, period),
    entity,
    period,
    MEMBER_USAGE_PREFIX,
    userIds === undefined
  )
  const [prefixUsage, tailUsage] = await Promise.all([
    prefix?.value ?? new Map<string, number>(),
    getBillingPeriodUsageCostByUser(
      entity,
      prefix ? { ...period, start: new Date(prefix.cutoff) } : period,
      undefined,
      db,
      userIds,
      budgetMs
    ),
  ])
  const wanted = userIds && new Set(userIds)
  const usage = new Map(tailUsage)
  for (const [userId, cost] of prefixUsage) {
    if (wanted && !wanted.has(userId)) continue
    // In decimal, so a member at exactly their limit is not pushed over it by float error.
    usage.set(userId, toNumber(toDecimal(cost).plus(usage.get(userId) ?? 0)))
  }
  return usage
}
