import { safeCompare } from '@sim/security/compare'
import { hmacSha256Hex } from '@sim/security/hmac'
import { canonicalJson } from '@sim/utils/object'
import { compareStrings } from '@sim/utils/string'
import { z } from 'zod'

/** People named on one activity entry, besides the person whose activity it is. */
export const MAX_ACTIVITY_COLLABORATORS = 10
/**
 * Entries one account may have returned at the instant a page stopped. A continuation skips
 * them; an account with more than this many entries at one instant stops there.
 */
const MAX_SEEN_AT_BOUND = 50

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

export interface ActivityPageResult<E extends ActivityEntry> {
  /** Newest first. */
  entries: (E & { accountId: string })[]
  /** Each continuing account's bound, or undefined when no page follows. */
  next?: Record<string, ActivityBound>
  /** Accounts that stopped without reading all their activity, for partial coverage. */
  stalled: string[]
}

function instant(value: string): number {
  return Date.parse(value)
}

function sameBound(left: ActivityBound, right: ActivityBound): boolean {
  return (
    instant(left.end) === instant(right.end) &&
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
 * keeps its bound, so the next page retries it from there; a page with only failed accounts left
 * has no continuation.
 */
export function mergeActivityPage<E extends ActivityEntry>(
  accounts: readonly AccountActivity<E>[],
  window: { start: string },
  topK: number
): ActivityPageResult<E> {
  const start = instant(window.start)
  let horizon: number | undefined
  const pending: (E & { accountId: string })[] = []
  const unfinished = new Set<string>()
  for (const account of accounts) {
    if (!account.read) continue
    const end = instant(account.bound.end)
    const seen = new Set(account.bound.seen)
    const keys = new Set<string>()
    for (const stream of account.streams) {
      if (stream.more) {
        const scanned = stream.scannedTo ? instant(stream.scannedTo) : end
        const floor = Number.isFinite(scanned) ? Math.min(scanned, end) : end
        horizon = horizon === undefined ? floor : Math.max(horizon, floor)
        unfinished.add(account.accountId)
      }
      for (const entry of stream.entries) {
        const at = instant(entry.at)
        if (!Number.isFinite(at) || at < start || at > end) continue
        if (at === end && seen.has(entry.key)) continue
        if (keys.has(entry.key)) continue
        keys.add(entry.key)
        pending.push({ ...entry, accountId: account.accountId })
      }
    }
  }
  pending.sort(
    (left, right) =>
      instant(right.at) - instant(left.at) ||
      compareStrings(left.accountId, right.accountId) ||
      compareStrings(left.key, right.key)
  )
  const ready =
    horizon === undefined ? pending : pending.filter((entry) => instant(entry.at) >= horizon)
  const entries = ready.slice(0, topK)
  const cut = ready.length > topK
  const last = entries.at(-1)
  const resume = cut && last ? instant(last.at) : horizon
  const next: Record<string, ActivityBound> = {}
  const stalled: string[] = []
  const continuing: string[] = []
  let progressed = false
  for (const account of accounts) {
    if (!account.read) {
      next[account.accountId] = account.bound
      continue
    }
    const remaining = pending.some(
      (entry) => entry.accountId === account.accountId && !entries.includes(entry)
    )
    if (resume === undefined || (!unfinished.has(account.accountId) && !remaining)) continue
    const resumeAt = new Date(resume).toISOString()
    const returnedAtResume = entries
      .filter((entry) => entry.accountId === account.accountId && instant(entry.at) === resume)
      .map((entry) => entry.key)
    const bound: ActivityBound = {
      end: resumeAt,
      seen: [
        ...new Set([
          ...(instant(account.bound.end) === resume ? account.bound.seen : []),
          ...returnedAtResume,
        ]),
      ],
    }
    if (bound.seen.length > MAX_SEEN_AT_BOUND) {
      stalled.push(account.accountId)
      continue
    }
    if (!sameBound(bound, account.bound)) progressed = true
    next[account.accountId] = bound
    continuing.push(account.accountId)
  }
  /** A page that moves no account's bound would be read again unchanged, so it ends here. */
  if (continuing.length && !progressed) return { entries, stalled: [...stalled, ...continuing] }
  return { entries, ...(continuing.length ? { next } : {}), stalled }
}

const boundSchema = z.object({
  end: z.string().datetime({ offset: true }),
  seen: z.array(z.string().max(32)).max(MAX_SEEN_AT_BOUND),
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
export type ActivityCursor = z.output<typeof cursorSchema>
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
