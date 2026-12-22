import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { randomInt } from '@sim/utils/random'
import { usageHourKey, type UsageSegment } from '@/lib/billing/core/usage-analytics'
import { getRedisClient } from '@/lib/core/config/redis'

const logger = createLogger('UsageSegmentCache')

/**
 * Expiry is jittered by up to this much, so a year of days written by one cold load
 * does not expire — and get recomputed — all at once.
 */
const TTL_JITTER_RATIO = 0.5

/**
 * How long an hour is kept. An hour is only read until its day settles and is
 * assembled from it, so it outlives that by a margin rather than by the day's TTL.
 */
const HOUR_TTL_MS = 36 * 60 * 60 * 1000

/**
 * The most recently settled days assembled from their cached hours. Only the day or
 * two since the last view can still be held hour by hour; asking for older ones
 * would only fetch keys that expired long ago.
 */
const ASSEMBLE_DAY_LIMIT = 2

/**
 * Cached runs this short between two stretches that must be read anyway are read
 * with them: one wider scan costs less than another round trip, and jittered expiry
 * otherwise scatters a window into many small queries.
 */
const MERGE_GAP_SEGMENTS = 2

/** Bump when a cached value's shape or meaning changes; old entries are then ignored. */
const KEY_VERSION = 'v1'

async function readStored(keys: string[]): Promise<(string | null)[]> {
  if (keys.length === 0) return []
  try {
    const redis = getRedisClient()
    return await redis.mget(...keys)
  } catch (error) {
    logger.warn('Usage segment cache read failed; reading the ledger', {
      error: getErrorMessage(error),
    })
    return keys.map(() => null)
  }
}

/**
 * A stored value, or `undefined` for a miss. An entry that does not parse — written by
 * an older shape, or corrupted — is a miss too: the ledger answers instead of a failed
 * page, and the fresh value overwrites it.
 */
function parseStored<T>(key: string, value: string | null | undefined): T | undefined {
  if (value == null) return undefined
  try {
    return JSON.parse(value) as T
  } catch (error) {
    logger.warn('Discarding unreadable usage segment', { key, error: getErrorMessage(error) })
    return undefined
  }
}

/** Fire-and-forget: a page never waits on, or fails because of, a cache write. */
function writeStored(entries: { key: string; value: string; ttlMs: number }[]): void {
  if (entries.length === 0) return
  const jittered = (ttlMs: number) => ttlMs + randomInt(0, Math.floor(ttlMs * TTL_JITTER_RATIO))
  const logWriteFailure = (error: unknown) => {
    logger.warn('Usage segment cache write failed', { error: getErrorMessage(error) })
  }
  try {
    const pipeline = getRedisClient().pipeline()
    for (const { key, value, ttlMs } of entries) pipeline.set(key, value, 'PX', jittered(ttlMs))
    pipeline.exec().catch(logWriteFailure)
  } catch (error) {
    logWriteFailure(error)
  }
}

interface ReadThroughSegmentsArgs<T> {
  /** Everything a value depends on besides its segment: entity, scope, timezone, dimension. */
  namespace: string
  segments: UsageSegment[]
  /** Aggregates one contiguous range, keyed by the viewer's local hour (`YYYY-MM-DDTHH`). */
  fetchRange: (from: Date, to: Date) => Promise<Map<string, T>>
  /** Folds several stretches' aggregates into one, to store a day as a single entry. */
  combine: (values: T[]) => T
  /**
   * Whether a fetched value can no longer change. One that can is served but never
   * stored, whatever the clock says — so a stretch still holding a running execution
   * is read again next time rather than cached as it looked mid-run.
   */
  isFinal?: (value: T) => boolean
  /** The value of a segment with no rows, which is cached like any other. */
  empty: T
  /**
   * How long a settled day is kept. Not a freshness bound for data that cannot
   * change — it is how long anything the settle lag missed can survive.
   */
  ttlMs: number
  /**
   * The longest span one `fetchRange` may cover. A longer gap is read in several, one after
   * another, so one gap never takes more than one connection.
   */
  maxRangeMs?: number
}

/**
 * Aggregates for a window, from the cache where a segment has settled and the
 * ledger otherwise, as `[day, value]` entries — a day can appear more than once.
 *
 * Every segment the cache cannot answer is read in as few ranges as `maxRangeMs` allows:
 * adjacent segments merge, so a cold load is a few scans of the window rather than one per
 * day. Each range is stored as soon as it is read, so a retry after a failed load resumes
 * from the ranges that succeeded. Each fetched hour is counted exactly once, under its own
 * day, whichever segment it is cached in. A cache failure costs a ledger read, never a page.
 */
export async function readThroughSegments<T>({
  namespace,
  segments,
  fetchRange,
  combine,
  isFinal = () => true,
  empty,
  ttlMs,
  maxRangeMs = Number.POSITIVE_INFINITY,
}: ReadThroughSegmentsArgs<T>): Promise<[string, T][]> {
  const keyOf = (segmentKey: string) => `usage-segment:${KEY_VERSION}:${namespace}:${segmentKey}`
  const settled = segments.filter((segment) => segment.settled)

  /**
   * A day that has just settled was, until now, cached hour by hour. Its hours are
   * asked for in the same round trip as everything else, so assembling it spares the
   * full-day rescan the first view after midnight would otherwise pay.
   */
  const assemblable = settled
    .filter((segment) => segment.key === segment.day)
    .slice(-ASSEMBLE_DAY_LIMIT)
  const hourKeys = assemblable.flatMap((segment) =>
    Array.from({ length: 24 }, (_, hour) => usageHourKey(segment.day, hour))
  )
  const stored = await readStored(
    [...settled, ...hourKeys].map((item) => keyOf(typeof item === 'string' ? item : item.key))
  )
  const storedHours = stored.slice(settled.length)

  const writes: { key: string; value: string; ttlMs: number }[] = []
  const cached = new Map<UsageSegment, T>()
  settled.forEach((segment, index) => {
    const value = parseStored<T>(keyOf(segment.key), stored[index])
    if (value !== undefined) cached.set(segment, value)
  })
  assemblable.forEach((segment, index) => {
    if (cached.has(segment)) return
    const hours = storedHours
      .slice(index * 24, index * 24 + 24)
      .map((hour, offset) => parseStored<T>(keyOf(usageHourKey(segment.day, offset)), hour))
    if (hours.some((hour) => hour === undefined)) return
    const value = combine(hours as T[])
    cached.set(segment, value)
    writes.push({ key: keyOf(segment.key), value: JSON.stringify(value), ttlMs })
  })

  const readAnyway = new Set(segments.filter((segment) => !cached.has(segment)))
  let run: UsageSegment[] = []
  for (const [index, segment] of segments.entries()) {
    if (cached.has(segment)) {
      run.push(segment)
      continue
    }
    const bounded = run.length > 0 && index - run.length > 0
    if (bounded && run.length <= MERGE_GAP_SEGMENTS) for (const gap of run) readAnyway.add(gap)
    run = []
  }

  writeStored(writes)

  /** Reads one contiguous range, stores its settled segments, and returns its days. */
  const readRange = async (range: UsageSegment[]): Promise<Map<string, T>> => {
    const byHour = await fetchRange(range[0].from, range[range.length - 1].to)
    const hoursByDay = new Map<string, T[]>()
    for (const [hour, value] of byHour) {
      const day = hour.slice(0, 10)
      const hours = hoursByDay.get(day)
      if (hours) hours.push(value)
      else hoursByDay.set(day, [value])
    }
    const byDay = new Map([...hoursByDay].map(([day, hours]) => [day, combine(hours)]))
    writeStored(
      range.flatMap((segment) => {
        if (!segment.settled || cached.has(segment)) return []
        const isDay = segment.key === segment.day
        const parts = isDay
          ? (hoursByDay.get(segment.day) ?? [])
          : [byHour.get(segment.key) ?? empty]
        if (!parts.every(isFinal)) return []
        return {
          key: keyOf(segment.key),
          value: JSON.stringify(isDay ? (byDay.get(segment.day) ?? combine([])) : parts[0]),
          ttlMs: isDay ? ttlMs : HOUR_TTL_MS,
        }
      })
    )
    return byDay
  }

  /** Contiguous stretches to read, each already cut into the ranges it is read in. */
  const gaps: UsageSegment[][][] = []
  let previous: UsageSegment | undefined
  for (const segment of segments) {
    if (!readAnyway.has(segment)) continue
    const gap = gaps[gaps.length - 1]
    const range = gap?.[gap.length - 1]
    if (!range || previous?.to.getTime() !== segment.from.getTime()) gaps.push([[segment]])
    else if (segment.to.getTime() - range[0].from.getTime() <= maxRangeMs) range.push(segment)
    else gap.push([segment])
    previous = segment
  }

  const entries: [string, T][] = []
  for (const [segment, value] of cached) {
    if (!readAnyway.has(segment)) entries.push([segment.day, value])
  }
  await Promise.all(
    gaps.map(async (gap) => {
      for (const range of gap) entries.push(...(await readRange(range)))
    })
  )
  return entries
}
