import { db } from '@sim/db'
import {
  contentUseTracking,
  document,
  documentLastUsed,
  workspaceFileLastUsed,
  workspaceFiles,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { chunkArray } from '@sim/utils/helpers'
import { eq, inArray, sql } from 'drizzle-orm'
import { LRUCache } from 'lru-cache'

const logger = createLogger('ContentUse')

/**
 * What a use stamps: knowledge base documents and workspace files by id, or by storage key where
 * only the key is in hand (a file served by key, an execution reading a `UserFile`).
 */
export interface ContentUse {
  documentIds?: readonly string[]
  documentKeys?: readonly string[]
  fileIds?: readonly string[]
  fileKeys?: readonly string[]
}

type Target = keyof ContentUse

const TARGET_NAMES: readonly Target[] = ['documentIds', 'documentKeys', 'fileIds', 'fileKeys']

const FLUSH_INTERVAL_MS = 30_000
/** Ids held before a flush is forced, and ids per statement. */
const FLUSH_THRESHOLD = 500
/** Ids held while writes are failing or slow; one past this is dropped. */
const MAX_PENDING = 10_000
const DAY_MS = 24 * 60 * 60 * 1000
/** How long an id or key that names no live document or workspace file is not looked up again. */
const MISS_TTL_MS = 60 * 60 * 1000
const TRACKER_ID = 'content-use'

interface ContentUseState {
  pending: Record<Target, Set<string>>
  pendingCount: number
  /** Items whose stamp is under a day old, each kept until its stamp turns a day old. */
  stamped: LRUCache<string, true>
  /** Ids and keys that named no live document or workspace file. */
  misses: LRUCache<string, true>
  timer?: ReturnType<typeof setInterval>
  handlersRegistered: boolean
  inFlight: Promise<void>
  flushQueued?: Promise<void>
  droppedIds: number
  draining: boolean
  /** The last flush could not write everything, so {@link FLUSH_THRESHOLD} forces no flush until one does. */
  failing: boolean
  trackingStarted: boolean
}

/**
 * One buffer per process, parked on `globalThis` rather than in module scope: the Trigger.dev build
 * and the Next.js bundles can each load their own copy of this module, and a stamp recorded through
 * one copy must still be written by the shutdown drain another copy registered.
 */
const STATE_KEY = Symbol.for('sim.content-use')

function state(): ContentUseState {
  const carrier = globalThis as { [STATE_KEY]?: ContentUseState }
  carrier[STATE_KEY] ??= {
    pending: emptyPending(),
    pendingCount: 0,
    // Wall clock, like the database stamps each entry's lifetime is measured from.
    stamped: new LRUCache({ max: 50_000, ttl: DAY_MS, perf: { now: () => Date.now() } }),
    misses: new LRUCache({ max: 10_000, ttl: MISS_TTL_MS }),
    handlersRegistered: false,
    inFlight: Promise.resolve(),
    droppedIds: 0,
    draining: false,
    failing: false,
    trackingStarted: false,
  }
  return carrier[STATE_KEY]
}

function emptyPending(): Record<Target, Set<string>> {
  return {
    documentIds: new Set(),
    documentKeys: new Set(),
    fileIds: new Set(),
    fileKeys: new Set(),
  }
}

/** Adds one value to the buffer, once, or counts it as dropped when the buffer is full. */
function hold(current: ContentUseState, target: Target, value: string): void {
  if (current.pending[target].has(value)) return
  if (current.pendingCount >= MAX_PENDING) {
    current.droppedIds += 1
    return
  }
  current.pending[target].add(value)
  current.pendingCount += 1
}

function scheduleFlush(current: ContentUseState): void {
  startContentUseRecorder()
  if (!current.timer) {
    current.timer = setInterval(() => void flushContentUse(), FLUSH_INTERVAL_MS)
    current.timer.unref?.()
  }
  if (current.draining || (!current.failing && current.pendingCount >= FLUSH_THRESHOLD))
    void flushContentUse()
}

/**
 * Registers the shutdown drain, once per process. Called when a process starts (server boot, each
 * Trigger.dev attempt), so a use recorded while a request drains after the signal is written at
 * once, and again on the first recorded use in case a process skipped startup.
 */
export function startContentUseRecorder(): void {
  const current = state()
  if (current.handlersRegistered) return
  current.handlersRegistered = true
  const onExit = async () => {
    current.draining = true
    await flushContentUse()
    // The timer may not fire again, so what a failed flush kept gets one more try here.
    if (current.pendingCount) await flushContentUse()
  }
  process.once('SIGTERM', onExit)
  process.once('SIGINT', onExit)
  process.once('beforeExit', onExit)
}

/**
 * Records that content of these documents or files was returned to a person or an agent. Each
 * item is stamped at most once a day; stamps are buffered and written together every 30 seconds,
 * at 500 ids while writes succeed, and on shutdown, so the caller never waits on the database.
 * Never throws.
 */
export function recordContentUse(use: ContentUse): void {
  try {
    const current = state()
    for (const target of TARGET_NAMES) {
      for (const value of use[target] ?? []) {
        // Postgres cannot store a NUL, so one would fail its whole batch on every retry.
        if (!value || value.includes('\0')) continue
        const key = `${target}:${value}`
        if (current.stamped.has(key) || current.misses.has(key)) continue
        hold(current, target, value)
      }
    }
    if (current.pendingCount) scheduleFlush(current)
  } catch (error) {
    logger.warn('Failed to record content use', { error: getErrorMessage(error) })
  }
}

/**
 * Records a use of the stored object at `key` by its storage context: workspace storage stamps a
 * workspace file, knowledge base storage a document's original, and every other context nothing.
 */
export function recordStorageKeyUse(context: string | null | undefined, key: string): void {
  if (context === 'workspace') recordContentUse({ fileKeys: [key] })
  else if (context === 'knowledge-base') recordContentUse({ documentKeys: [key] })
}

/**
 * Writes every pending stamp, after any flush already writing; while one waits to run, later
 * calls share it. A failed write is logged and its ids held for the next flush.
 */
export function flushContentUse(): Promise<void> {
  const current = state()
  if (current.flushQueued) return current.flushQueued
  const queued = current.inFlight
    .then(() => {
      current.flushQueued = undefined
      return writePending(current)
    })
    .catch((error: unknown) => {
      current.flushQueued = undefined
      logger.warn('Content use flush failed', { error: getErrorMessage(error) })
    })
  current.flushQueued = queued
  current.inFlight = queued
  return queued
}

async function writePending(current: ContentUseState): Promise<void> {
  if (current.droppedIds) {
    logger.warn('Dropped content use stamps while writes were behind', {
      droppedIds: current.droppedIds,
    })
    current.droppedIds = 0
  }
  if (!current.pendingCount) return
  // No stamp is written before the tracking start is: a stamp without it has no boundary.
  if (!(await startTracking(current))) {
    current.failing = true
    return
  }
  const batch = current.pending
  current.pending = emptyPending()
  current.pendingCount = 0
  let failed = false
  for (const target of TARGET_NAMES) {
    for (const values of chunkArray([...batch[target]], FLUSH_THRESHOLD)) {
      if (await writeBatch(current, target, values)) continue
      failed = true
      for (const value of values) hold(current, target, value)
    }
  }
  current.failing = failed
}

/** When content-use recording began, or null when nothing has been recorded yet. */
export async function readContentUseTrackingStart(): Promise<Date | null> {
  const [row] = await db
    .select({ trackingStartedAt: contentUseTracking.trackingStartedAt })
    .from(contentUseTracking)
    .where(eq(contentUseTracking.id, TRACKER_ID))
    .limit(1)
  return row?.trackingStartedAt ?? null
}

/**
 * Stores when recording began, once: the first flush in any process wins. False when it could not
 * be stored, so the pending stamps wait for the next flush.
 */
async function startTracking(current: ContentUseState): Promise<boolean> {
  if (current.trackingStarted) return true
  try {
    await db
      .insert(contentUseTracking)
      .values({ id: TRACKER_ID, trackingStartedAt: sql`now()` })
      .onConflictDoNothing()
    current.trackingStarted = true
    return true
  } catch (error) {
    logger.warn('Failed to store content use tracking start', { error: getErrorMessage(error) })
    return false
  }
}

/** Each target's side table and the column of the live parent row the recorded value names. */
const DOCUMENT_STAMP = {
  side: documentLastUsed,
  sideId: documentLastUsed.documentId,
  parent: document,
  live: sql`${document.deletedAt} IS NULL`,
}
const FILE_STAMP = {
  side: workspaceFileLastUsed,
  sideId: workspaceFileLastUsed.fileId,
  parent: workspaceFiles,
  live: sql`${workspaceFiles.deletedAt} IS NULL`,
}
const TARGETS = {
  documentIds: { ...DOCUMENT_STAMP, match: document.id },
  documentKeys: { ...DOCUMENT_STAMP, match: document.storageKey },
  fileIds: { ...FILE_STAMP, match: workspaceFiles.id },
  fileKeys: { ...FILE_STAMP, match: workspaceFiles.key },
} satisfies Record<Target, unknown>

/** Stamps one batch and remembers each answer. False when the write failed. */
async function writeBatch(
  current: ContentUseState,
  target: Target,
  values: string[]
): Promise<boolean> {
  const { side, sideId, parent, live, match } = TARGETS[target]
  const id = sql.identifier(sideId.name)
  try {
    const rows = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '5s'`)
      // Rows are locked in id order, so overlapping batches from two processes cannot deadlock.
      return tx.execute<{ value: string; last_used_at: Date | string }>(sql`
        WITH resolved AS (
          SELECT ${parent.id} AS id, ${match} AS value FROM ${parent}
          WHERE ${inArray(match, values)} AND ${live}
        ),
        upserted AS (
          INSERT INTO ${side} (${id}, last_used_at)
          SELECT id, now() FROM resolved ORDER BY id
          ON CONFLICT (${id}) DO UPDATE SET last_used_at = excluded.last_used_at
          WHERE ${side}.last_used_at < now() - interval '1 day'
          RETURNING ${id} AS id, last_used_at
        )
        SELECT resolved.value, COALESCE(upserted.last_used_at, existing.last_used_at) AS last_used_at
        FROM resolved
        LEFT JOIN upserted ON upserted.id = resolved.id
        LEFT JOIN ${side} existing ON existing.${id} = resolved.id`)
    })
    const resolved = new Set<string>()
    for (const row of rows) {
      resolved.add(row.value)
      const age = Date.now() - new Date(row.last_used_at).getTime()
      current.stamped.set(`${target}:${row.value}`, true, {
        ttl: Math.max(1, Math.min(DAY_MS, DAY_MS - age)),
      })
    }
    for (const value of values)
      if (!resolved.has(value)) current.misses.set(`${target}:${value}`, true)
    return true
  } catch (error) {
    logger.warn('Failed to record content use', {
      target,
      ids: values.length,
      error: getErrorMessage(error),
    })
    return false
  }
}
