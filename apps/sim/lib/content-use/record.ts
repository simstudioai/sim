import { AsyncLocalStorage } from 'node:async_hooks'
import { db } from '@sim/db'
import { contentUseTracking, document, workspaceFiles } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { chunkArray } from '@sim/utils/helpers'
import { inArray, type SQL, sql } from 'drizzle-orm'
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

const TARGETS = {
  documentIds: { table: document, column: document.id, live: undefined },
  documentKeys: { table: document, column: document.storageKey, live: document.deletedAt },
  fileIds: { table: workspaceFiles, column: workspaceFiles.id, live: undefined },
  fileKeys: { table: workspaceFiles, column: workspaceFiles.key, live: workspaceFiles.deletedAt },
} as const

type Target = keyof typeof TARGETS

const TARGET_NAMES = Object.keys(TARGETS) as Target[]

const FLUSH_INTERVAL_MS = 30_000
/** Ids held before a flush is forced, and ids per UPDATE. */
const FLUSH_THRESHOLD = 500
/** Ids held while writes are failing or slow; a new id past this is dropped. */
const MAX_PENDING = 10_000
const DAY_MS = 24 * 60 * 60 * 1000
const TRACKER_ID = 'content-use'

/**
 * Items whose stamp is known to be under a day old, so a repeat use writes nothing. An item enters
 * only once the database confirms its stamp, so one skipped while locked is tried on its next use.
 */
const stamped = new LRUCache<string, true>({ max: 50_000, ttl: DAY_MS })

/** Set while a caller reads content it does not return, such as a grep scanning files. */
const suppressed = new AsyncLocalStorage<true>()

let pending = emptyPending()
let pendingCount = 0
let timer: ReturnType<typeof setInterval> | undefined
let handlersRegistered = false
let inFlight: Promise<void> = Promise.resolve()
let flushQueued: Promise<void> | undefined
let droppedIds = 0
let draining = false
let trackingStarted = false

function emptyPending(): Record<Target, Set<string>> {
  return {
    documentIds: new Set(),
    documentKeys: new Set(),
    fileIds: new Set(),
    fileKeys: new Set(),
  }
}

function scheduleFlush(): void {
  if (draining || pendingCount >= FLUSH_THRESHOLD) void flushContentUse()
  else if (!timer) {
    timer = setInterval(() => void flushContentUse(), FLUSH_INTERVAL_MS)
    timer.unref?.()
  }
}

/**
 * Called when a process starts (server boot, each Trigger.dev attempt). Only the first call
 * registers handlers, so stamps still pending at shutdown are written before the process exits.
 */
export function startContentUseRecorder(): void {
  if (handlersRegistered) return
  handlersRegistered = true
  const onExit = async () => {
    draining = true
    await flushContentUse()
  }
  process.once('SIGTERM', onExit)
  process.once('SIGINT', onExit)
  process.once('beforeExit', onExit)
}

/**
 * Records that content of these documents or files was returned to a person or an agent. Each
 * item is stamped at most once a day; stamps are buffered and written together every 30 seconds,
 * at 500 ids, and on shutdown, so the caller never waits on the database. Never throws.
 */
export function recordContentUse(use: ContentUse): void {
  if (suppressed.getStore()) return
  try {
    for (const target of TARGET_NAMES) {
      for (const value of use[target] ?? []) {
        if (!value || pending[target].has(value) || stamped.has(`${target}:${value}`)) continue
        if (pendingCount >= MAX_PENDING) {
          droppedIds += 1
          continue
        }
        pending[target].add(value)
        pendingCount += 1
      }
    }
    if (pendingCount) scheduleFlush()
  } catch (error) {
    logger.warn('Failed to record content use', { error: getErrorMessage(error) })
  }
}

/**
 * Records a use of the stored object at `key`: a knowledge base document's original when the key
 * is in knowledge base storage, otherwise a workspace file.
 */
export function recordStorageKeyUse(context: string, key: string): void {
  recordContentUse(context === 'knowledge-base' ? { documentKeys: [key] } : { fileKeys: [key] })
}

/**
 * Runs `read` without recording the content it reads as used, for a caller that returns only part
 * of what it reads (a grep returns matching files) and records that part itself afterwards.
 */
export function withoutContentUse<T>(read: () => Promise<T>): Promise<T> {
  return suppressed.run(true, read)
}

/**
 * Writes every pending stamp, after any flush already writing; while one waits to run, later
 * calls share it. A failed write is logged and its ids dropped, to be stamped on their next use.
 */
export function flushContentUse(): Promise<void> {
  if (flushQueued) return flushQueued
  const queued = inFlight
    .then(() => {
      flushQueued = undefined
      return writePending()
    })
    .catch((error: unknown) => {
      flushQueued = undefined
      logger.warn('Content use flush failed', { error: getErrorMessage(error) })
    })
  flushQueued = queued
  inFlight = queued
  return queued
}

async function writePending(): Promise<void> {
  if (droppedIds) {
    logger.warn('Dropped content use stamps while writes were behind', { droppedIds })
    droppedIds = 0
  }
  const batch = pending
  pending = emptyPending()
  if (!pendingCount) return
  pendingCount = 0
  await startTracking()
  for (const target of TARGET_NAMES) {
    for (const values of chunkArray([...batch[target]], FLUSH_THRESHOLD))
      await writeBatch(target, values)
  }
}

/** Stores when recording began, once: the first flush in any process wins. */
async function startTracking(): Promise<void> {
  if (trackingStarted) return
  try {
    await db
      .insert(contentUseTracking)
      .values({ id: TRACKER_ID, trackingStartedAt: sql`now()` })
      .onConflictDoNothing()
    trackingStarted = true
  } catch (error) {
    logger.warn('Failed to store content use tracking start', { error: getErrorMessage(error) })
  }
}

/**
 * One UPDATE per batch. Rows stamped within the day are left alone, and a row another transaction
 * holds is skipped rather than waited on. Caches every item whose stamp is now under a day old:
 * those it stamped, and those already fresh.
 */
async function writeBatch(target: Target, values: string[]): Promise<void> {
  const { table, column, live } = TARGETS[target]
  const match: SQL = live
    ? sql`${inArray(column, values)} AND ${live} IS NULL`
    : inArray(column, values)
  try {
    const rows = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '5s'`)
      return tx.execute<{ value: string }>(sql`
        WITH due AS (
          SELECT ${table.id} AS id FROM ${table}
          WHERE ${match}
            AND (${table.lastUsedAt} IS NULL OR ${table.lastUsedAt} < now() - interval '1 day')
          FOR UPDATE SKIP LOCKED
        ), touched AS (
          UPDATE ${table} SET last_used_at = now() FROM due WHERE ${table.id} = due.id
          RETURNING ${column} AS value
        )
        SELECT value FROM touched
        UNION
        SELECT ${column} AS value FROM ${table}
        WHERE ${match} AND ${table.lastUsedAt} >= now() - interval '1 day'`)
    })
    for (const row of rows) stamped.set(`${target}:${row.value}`, true)
  } catch (error) {
    logger.warn('Failed to record content use', {
      target,
      ids: values.length,
      error: getErrorMessage(error),
    })
  }
}
