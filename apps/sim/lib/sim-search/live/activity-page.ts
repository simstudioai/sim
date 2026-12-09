import { safeCompare } from '@sim/security/compare'
import { hmacSha256Hex } from '@sim/security/hmac'
import { canonicalJson } from '@sim/utils/object'
import { compareStrings } from '@sim/utils/string'
import { z } from 'zod'
import { fingerprint } from '@/lib/api/cursor-binding'
import type { NativeActivityEvent } from '@/lib/sim-search/live/types'

/** People named on one activity entry, besides the person whose activity it is. */
const MAX_ACTIVITY_COLLABORATORS = 10
/**
 * Entries one account may have returned at the instant a page stopped. A continuation skips
 * them; an account with more than this many entries at one instant stops there.
 */
const MAX_SEEN_AT_BOUND = 50
/** Pages that retry a failed account before it is reported as not read. */
const MAX_ACTIVITY_RETRIES = 1

/** The distinct, nonempty names on one activity entry, at most {@link MAX_ACTIVITY_COLLABORATORS}. */
export function collaboratorNames(names: readonly string[]): string[] {
  return [...new Set(names.map((name) => name.trim()).filter(Boolean))].slice(
    0,
    MAX_ACTIVITY_COLLABORATORS
  )
}

/**
 * The seen-key of an entry: short and opaque, since a cursor carries it. Providers compute it too,
 * to pass over the entries at a bound an earlier page returned before spending work on them.
 */
export function activityEntryKey(event: NativeActivityEvent): string {
  return fingerprint(
    JSON.stringify([
      event.action,
      event.document.container,
      event.document.dedupeKey ?? event.document.id,
    ])
  ).slice(0, 16)
}

/** The earliest of the valid instants, as ISO, or undefined when none parses. */
export function oldestInstant(values: readonly (string | undefined)[]): string | undefined {
  let oldest: number | undefined
  for (const value of values) {
    const time = Date.parse(value ?? '')
    if (Number.isFinite(time) && (oldest === undefined || time < oldest)) oldest = time
  }
  return oldest === undefined ? undefined : new Date(oldest).toISOString()
}

/**
 * Where one account's next page resumes: its streams are read again up to `end` (inclusive), and
 * the entries at exactly `end` that an earlier page returned, named by `seen`, are skipped.
 */
export interface ActivityBound {
  end: string
  seen: string[]
  /** The account's source, so a page can still name an account that is no longer connected. */
  source?: string
  /** Pages that already retried this bound after the account failed; one retry is allowed. */
  retries?: number
}

/** One activity entry ready to merge: when it happened and the key naming it within its account. */
export interface ActivityEntry {
  at: string
  key: string
}

interface ActivityStreamRead<E extends ActivityEntry> {
  entries: E[]
  more: boolean
  scannedTo?: string
}

/** One account's part of a page: the bound it was read with and what it returned. */
export type AccountActivity<E extends ActivityEntry> = {
  accountId: string
  bound: ActivityBound
} & ({ read: true; streams: ActivityStreamRead<E>[] } | { read: false })

/**
 * Why an account stopped before reading all its activity: a listing could not page past items
 * newer than its bound, more entries than a cursor can name sat at one instant, it held the
 * others at a bound it could not move past, it failed again on its one retry, or it failed and
 * the listing ended before it could be retried.
 */
export type ActivityStopReason =
  | 'unreachable'
  | 'crowded'
  | 'no_progress'
  | 'failed_again'
  | 'not_retried'

interface ActivityPageResult<E extends ActivityEntry> {
  /** Newest first. */
  entries: (E & { accountId: string })[]
  /** Each continuing account's bound, or undefined when no page follows. */
  next?: Record<string, ActivityBound>
  /** Accounts that stopped without reading all their activity, and why. */
  stopped: { accountId: string; reason: ActivityStopReason }[]
}

function sameBound(left: ActivityBound, right: ActivityBound): boolean {
  return (
    Date.parse(left.end) === Date.parse(right.end) &&
    left.seen.length === right.seen.length &&
    left.seen.every((key) => right.seen.includes(key))
  )
}

/**
 * Merges one page of several accounts' activity, newest first, without dropping anything a
 * later page could not reach. Every stream is read newest first, so its unread items sort at or
 * before the oldest instant it scanned; past the latest such instant of any stream with more, an
 * entry might be preceded by one not yet read. Entries before that horizon wait for the next
 * page, which reads every account again up to where this page stopped. An account that failed
 * keeps its bound, so the next page retries it once from there; its entries, newer than the
 * others' bounds, then arrive out of order on that page rather than being lost.
 */
export function mergeActivityPage<E extends ActivityEntry>(
  accounts: readonly AccountActivity<E>[],
  window: { start: string },
  topK: number
): ActivityPageResult<E> {
  const start = Date.parse(window.start)
  let horizon: number | undefined
  const pending: { entry: E & { accountId: string }; time: number }[] = []
  const unfinished = new Set<string>()
  const stopped: ActivityPageResult<E>['stopped'] = []
  /**
   * A listing with more to read that scanned nothing at or before its bound cannot advance: the
   * next page would read the same newer items. Only its account stops; holding every account at
   * that bound would end the whole listing.
   */
  const unreachable = new Set(
    accounts.flatMap((account) =>
      account.read &&
      account.streams.some((stream) => {
        if (!stream.more) return false
        const scanned = Date.parse(stream.scannedTo ?? '')
        return !Number.isFinite(scanned) || scanned > Date.parse(account.bound.end)
      })
        ? [account.accountId]
        : []
    )
  )
  for (const accountId of unreachable) stopped.push({ accountId, reason: 'unreachable' })
  for (const account of accounts) {
    if (!account.read) continue
    const end = Date.parse(account.bound.end)
    const seen = new Set(account.bound.seen)
    const keys = new Set<string>()
    for (const stream of account.streams) {
      if (stream.more && !unreachable.has(account.accountId)) {
        const floor = Date.parse(stream.scannedTo ?? '')
        horizon = horizon === undefined ? floor : Math.max(horizon, floor)
        unfinished.add(account.accountId)
      }
      for (const entry of stream.entries) {
        const time = Date.parse(entry.at)
        if (!Number.isFinite(time) || time < start || time > end) continue
        if ((time === end && seen.has(entry.key)) || keys.has(entry.key)) continue
        keys.add(entry.key)
        pending.push({ entry: { ...entry, accountId: account.accountId }, time })
      }
    }
  }
  pending.sort(
    (left, right) =>
      right.time - left.time ||
      compareStrings(left.entry.accountId, right.entry.accountId) ||
      compareStrings(left.entry.key, right.entry.key)
  )
  const ready = horizon === undefined ? pending : pending.filter(({ time }) => time >= horizon)
  const returned = ready.slice(0, topK)
  const cut = ready.length > topK
  const last = returned.at(-1)
  const resume = cut && last ? last.time : horizon
  /** Accounts with an entry this page read but did not return, which the next page must reach. */
  const returnedItems = new Set(returned)
  const remaining = new Set(
    pending.filter((item) => !returnedItems.has(item)).map(({ entry }) => entry.accountId)
  )
  const next: Record<string, ActivityBound> = {}
  const continuing: string[] = []
  let progressed = false
  for (const account of accounts) {
    if (!account.read) {
      /** A failed account is retried once from its bound, then reported as not read. */
      if ((account.bound.retries ?? 0) >= MAX_ACTIVITY_RETRIES)
        stopped.push({ accountId: account.accountId, reason: 'failed_again' })
      else next[account.accountId] = { ...account.bound, retries: (account.bound.retries ?? 0) + 1 }
      continue
    }
    if (
      unreachable.has(account.accountId) ||
      resume === undefined ||
      (!unfinished.has(account.accountId) && !remaining.has(account.accountId))
    )
      continue
    /**
     * A bound never moves later: an account that recovers after a failure resumes above the
     * others, and moving theirs up to it would return their entries again.
     */
    const ownEnd = Date.parse(account.bound.end)
    const end = Math.min(resume, ownEnd)
    const returnedAtEnd = returned
      .filter(({ entry, time }) => entry.accountId === account.accountId && time === end)
      .map(({ entry }) => entry.key)
    const bound: ActivityBound = {
      end: new Date(end).toISOString(),
      seen: [...new Set([...(ownEnd === end ? account.bound.seen : []), ...returnedAtEnd])],
    }
    if (bound.seen.length > MAX_SEEN_AT_BOUND) {
      stopped.push({ accountId: account.accountId, reason: 'crowded' })
      continue
    }
    if (!sameBound(bound, account.bound)) progressed = true
    next[account.accountId] = bound
    continuing.push(account.accountId)
  }
  const entries = returned.map(({ entry }) => entry)
  /**
   * A page that returned nothing and moved no bound would be read again unchanged. The accounts
   * whose listings pin the horizon are the ones that cannot advance, so only they stop; the
   * others continue below it on the next page. Returning entries is progress even when the
   * remaining bounds stay put, as when a recovered account catches up above the others.
   */
  if (continuing.length && !progressed && !entries.length) {
    const pinning = continuing.filter((accountId) => {
      const account = accounts.find((candidate) => candidate.accountId === accountId)
      return (
        account?.read &&
        account.streams.some(
          (stream) => stream.more && Date.parse(stream.scannedTo ?? '') === horizon
        )
      )
    })
    for (const accountId of pinning.length ? pinning : [...continuing]) {
      stopped.push({ accountId, reason: 'no_progress' })
      delete next[accountId]
      continuing.splice(continuing.indexOf(accountId), 1)
    }
  }
  /**
   * An account that failed is retried on the next page while this one made progress; a page
   * where only failed accounts were left, and failed again, ends the listing.
   */
  const retrying = Object.keys(next).filter((accountId) => !continuing.includes(accountId))
  if (continuing.length || (retrying.length && entries.length)) return { entries, next, stopped }
  /** A listing that ends here leaves the failed accounts it would have retried unread. */
  for (const accountId of retrying) stopped.push({ accountId, reason: 'not_retried' })
  return { entries, stopped }
}

const boundSchema = z.object({
  end: z.string().datetime({ offset: true }),
  seen: z.array(z.string().max(32)).max(MAX_SEEN_AT_BOUND),
  source: z.string().max(64).optional(),
  retries: z.number().int().min(0).max(MAX_ACTIVITY_RETRIES).optional(),
})
const cursorSchema = z
  .object({
    v: z.literal(1),
    /** Fingerprint of the caller and the request the cursor continues. */
    scope: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
    start: z.string().datetime({ offset: true }),
    end: z.string().datetime({ offset: true }),
    accounts: z.record(z.string().max(200), boundSchema),
  })
  .strict()
type ActivityCursor = z.output<typeof cursorSchema>
const signedCursorSchema = cursorSchema.extend({ signature: z.string().regex(/^[a-f0-9]{64}$/) })

function cursorSignature(cursor: ActivityCursor, secret: string): string {
  return hmacSha256Hex(`live-activity-cursor:${canonicalJson(cursor)}`, secret)
}

/** A signed, opaque continuation of one activity listing. */
export function writeActivityCursor(cursor: ActivityCursor, secret: string): string {
  return Buffer.from(
    JSON.stringify({ ...cursor, signature: cursorSignature(cursor, secret) })
  ).toString('base64url')
}

/**
 * The continuation a cursor names, or undefined when it is malformed, altered, or minted for
 * another caller or request than `scope`.
 */
export function readActivityCursor(
  value: string,
  scope: string,
  secret: string
): ActivityCursor | undefined {
  try {
    const { signature, ...cursor } = signedCursorSchema.parse(
      JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
    )
    if (!safeCompare(signature, cursorSignature(cursor, secret))) return undefined
    return cursor.scope === scope ? cursor : undefined
  } catch {
    return undefined
  }
}
