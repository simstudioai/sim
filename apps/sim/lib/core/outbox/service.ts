import { db } from '@sim/db'
import { outboxEvent } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { describeError, toError } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { truncate } from '@sim/utils/string'
import { and, asc, desc, eq, inArray, lte, ne, sql } from 'drizzle-orm'
import {
  dueOutboxWorkQuery,
  isStuckProcessing,
  readyEventTypesQuery,
  STUCK_PROCESSING_THRESHOLD_MS,
} from '@/lib/core/outbox/queries'
import type { DbOrTx } from '@/lib/db/types'

const logger = createLogger('OutboxService')

const DEFAULT_MAX_ATTEMPTS = 10
/** Most events one {@link enqueueOutboxEvents} call may insert. */
export const MAX_BULK_ENQUEUE_EVENTS = 1_000
const MAX_PERSISTED_ERROR_LENGTH = 500
const MAX_REAPED_EVENTS = 1_000

/**
 * Bounds a handler failure before persisting it to `last_error`. Driver
 * errors ("Failed query: ...\nparams: ...") embed every bound parameter,
 * which can include user credentials from handler payloads — the parameter
 * tail is dropped and the rest is capped.
 */
function toPersistedHandlerError(error: unknown): string {
  return truncate(toError(error).message.split(/\nparams: /)[0], MAX_PERSISTED_ERROR_LENGTH)
}
const MAX_BACKOFF_MS = 60 * 60 * 1000 // 1 hour
const BASE_BACKOFF_MS = 1000 // 1 second, doubled per attempt
/** Ordinary handlers keep a short window; longer handlers explicitly opt in below the stale-lease limit. */
const DEFAULT_HANDLER_TIMEOUT_MS = 90 * 1000

/**
 * A handler failure no retry can fix: the event moves straight to `dead_letter` with the message
 * as its last error, for an operator to act on, instead of retrying until its attempts run out.
 */
export class OutboxPermanentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OutboxPermanentError'
  }
}

class OutboxHandlerTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Outbox handler timed out after ${timeoutMs}ms`)
    this.name = 'OutboxHandlerTimeoutError'
  }
}

/**
 * Context passed to every outbox handler. Use `eventId` as the Stripe
 * (or any external service) idempotency key so that handler retries
 * collapse on the external side: a second execution of the same event
 * lands on the same Stripe invoice id / charge id rather than creating
 * a duplicate. The outbox lease CAS handles our DB side.
 */
export interface OutboxEventContext {
  eventId: string
  eventType: string
  /** How many times this event has been attempted (zero on first run). */
  attempts: number
  /** Maximum attempts before this event is dead-lettered. */
  maxAttempts: number
  /**
   * Aborted when the handler exceeds its lease-bound execution window.
   * External-operation handlers must stop before performing another side effect.
   */
  signal: AbortSignal
  /** Hard deadline for this handler invocation, including handlers with a longer execution window. */
  deadlineAt?: number
  /**
   * Durably shallow-merge fields into this event's JSON payload while the
   * current processing lease is still held. Long-running handlers can
   * checkpoint externally-created IDs so
   * a crash/retry resumes from the durable outbox operation instead of needing
   * a second job-state table.
   *
   * Throws if the row was reaped and reclaimed by another worker. Callers must
   * stop processing immediately in that case; the newer lease owns the event.
   */
  checkpointPayload(patch: Record<string, unknown>): Promise<void>
}

/**
 * A handler invoked by the outbox worker for events of a given type.
 * Throwing bumps `attempts` and schedules a retry via exponential
 * backoff; a successful return transitions the event to `completed`.
 */
export interface DeferredOutboxHandlerResult {
  outcome: 'deferred'
  reason: string
  minimumBackoffMs?: number
  /**
   * Defaults to true for an external acknowledgement with a finite retry
   * budget. False is reserved for waits on an internal dependency whose own
   * outbox row independently reaches completed or dead-letter, and for
   * bounded continuation after durable progress (`continueOutboxHandler`),
   * external polling with a separately persisted, finite poll allowance, or a
   * periodic bounded storage inventory that discovers objects arriving after
   * the finite retirement cleanup has completed.
   */
  consumeAttempt?: boolean
  /** Reset consecutive failures only after a complete successful recurring sweep. */
  resetAttempts?: boolean
}

export function deferOutboxHandler(
  reason: string,
  minimumBackoffMs?: number,
  consumeAttempt = true
): DeferredOutboxHandlerResult {
  return {
    outcome: 'deferred',
    reason,
    ...(minimumBackoffMs !== undefined ? { minimumBackoffMs } : {}),
    ...(consumeAttempt ? {} : { consumeAttempt: false }),
  }
}

/**
 * Yields after durable progress so the worker re-runs the event without
 * spending an attempt. For bounded batches whose remaining work shrinks on
 * every run; a run that made no progress must throw or `deferOutboxHandler`
 * instead, or the event never reaches a terminal state.
 */
export function continueOutboxHandler(
  reason: string,
  minimumBackoffMs?: number
): DeferredOutboxHandlerResult {
  return deferOutboxHandler(reason, minimumBackoffMs, false)
}

export type OutboxHandler<T = unknown> = ((
  payload: T,
  context: OutboxEventContext
) => Promise<undefined | DeferredOutboxHandlerResult> | Promise<void>) & {
  readonly timeoutMs?: number
}

/** Opts a handler into a bounded execution window that expires before the stale-lease reaper. */
export function withOutboxHandlerTimeout<T>(
  handler: OutboxHandler<T>,
  timeoutMs: number
): OutboxHandler<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 550_000) {
    throw new Error('Outbox handler timeout must be between 1 and 550000 milliseconds')
  }
  return Object.assign(handler, { timeoutMs })
}

/** Map of `eventType` → handler, served lazily through a {@link LazyOutboxHandlerGroup}. */
export type OutboxHandlerRegistry = Record<string, OutboxHandler>

/**
 * A handler module imported only when one of its event types is due. `events` lists exactly
 * the keys of the registry `load` resolves to; a type absent from `events` is never served and
 * dead-letters as unhandled.
 */
export interface LazyOutboxHandlerGroup {
  readonly events: readonly string[]
  readonly load: () => Promise<OutboxHandlerRegistry>
}

export interface EnqueueOptions {
  /** Caller-owned idempotency key. Defaults to a generated UUID. */
  id?: string
  /** Total attempts before the event moves to `dead_letter`. Default 10. */
  maxAttempts?: number
  /** Earliest time a worker may pick up this event. Default now. */
  availableAt?: Date
}

export interface ProcessOutboxResult {
  processed: number
  retried: number
  deadLettered: number
  leaseLost: number
  reaped: number
  /** Ready event types left pending because their handler module failed to import. */
  unloadedEventTypes: string[]
}

export type ProcessSingleOutboxResult =
  | 'completed'
  | 'pending'
  | 'dead_letter'
  | 'lease_lost'
  | 'not_found'
  | 'processing'

/**
 * Transactional outbox for reliable "DB write + external system" flows.
 *
 * Callers enqueue an event *inside* a `db.transaction` alongside the
 * primary write; the event row commits or rolls back with the business
 * data. A polling worker (invoked via the cron endpoint) claims pending
 * rows with `SELECT ... FOR UPDATE SKIP LOCKED`, marks them as
 * `processing`, runs the registered handler outside the transaction,
 * and transitions the event to `completed` / `pending` (retry) /
 * `dead_letter` (max attempts exceeded).
 *
 * Two-phase claim-then-process keeps external API calls out of DB
 * transactions. A reaper at the top of each run reclaims `processing`
 * rows whose worker died mid-operation (stale `lockedAt`).
 *
 * Enqueue must be called with a `tx` from `db.transaction` so atomicity
 * with the primary write is preserved. `db` itself is also accepted but
 * then the caller must guarantee the enqueue and the primary write share
 * a transaction some other way (or none at all).
 */
export async function enqueueOutboxEvent<T>(
  executor: Pick<typeof db, 'insert'>,
  eventType: string,
  payload: T,
  options: EnqueueOptions = {}
): Promise<string> {
  const id = options.id ?? generateId()
  await executor.insert(outboxEvent).values({
    id,
    eventType,
    payload: payload as never,
    maxAttempts: options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    availableAt: options.availableAt ?? new Date(),
  })
  logger.info('Enqueued outbox event', { id, eventType })
  return id
}

export async function enqueueOutboxEvents<T>(
  executor: Pick<typeof db, 'insert'>,
  eventType: string,
  payloads: readonly T[],
  options: EnqueueOptions = {}
): Promise<string[]> {
  if (payloads.length === 0) return []
  if (payloads.length > MAX_BULK_ENQUEUE_EVENTS) {
    throw new Error(`Cannot enqueue more than ${MAX_BULK_ENQUEUE_EVENTS} outbox events at once`)
  }

  const availableAt = options.availableAt ?? new Date()
  const rows = payloads.map((payload) => ({
    id: generateId(),
    eventType,
    payload: payload as never,
    maxAttempts: options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    availableAt,
  }))
  await executor.insert(outboxEvent).values(rows)
  logger.info('Enqueued outbox event batch', { eventType, count: rows.length })
  return rows.map((row) => row.id)
}

export interface CoalescedOutboxEnqueueOptions extends EnqueueOptions {
  /**
   * One scalar payload field that identifies the subject of this event.
   *
   * Callers must already serialize writers for this subject with their domain
   * lock. The helper row-locks an existing pending event against the worker,
   * then extends its delivery deadline instead of creating another row.
   */
  coalesceOn: {
    payloadKey: string
    payloadValue: string
  }
  /**
   * Which time a pending event keeps when it already has one: the later (default), so a burst of
   * mutations settles before the side effect runs, or the earlier, so new information that the
   * work is ready now cuts a wait short.
   */
  keep?: 'later' | 'earlier'
  /**
   * Coalesce only onto a pending event no worker has attempted yet. One that failed and waits to
   * retry has spent part of its attempt budget, so new work gets a fresh event instead.
   */
  unattemptedOnly?: boolean
}

/**
 * Enqueues an outbox event or extends the settle window of the pending event
 * for the same subject.
 *
 * This is for coalescing a burst of transactional mutations into one eventual
 * side effect (for example, several workspace moves that all update the same
 * surviving invitation). It intentionally coalesces only `pending` rows:
 * processing/completed work already crossed the external-side-effect boundary
 * and must not be rewritten.
 *
 * Concurrency between domain writers is supplied by the caller's existing
 * subject lock. `FOR UPDATE` covers the outbox-worker race so a due row cannot
 * be claimed while its `availableAt` is being extended.
 */
export async function enqueueOrReschedulePendingOutboxEvent<T>(
  executor: Pick<typeof db, 'select' | 'insert' | 'update'>,
  eventType: string,
  payload: T,
  options: CoalescedOutboxEnqueueOptions
): Promise<string> {
  const [existing] = await executor
    .select({ id: outboxEvent.id, availableAt: outboxEvent.availableAt })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, eventType),
        eq(outboxEvent.status, 'pending'),
        options.unattemptedOnly ? eq(outboxEvent.attempts, 0) : undefined,
        sql`${outboxEvent.payload} ->> ${options.coalesceOn.payloadKey} = ${options.coalesceOn.payloadValue}`
      )
    )
    .orderBy(desc(outboxEvent.createdAt), desc(outboxEvent.id))
    .for('update')
    .limit(1)

  if (!existing) {
    return enqueueOutboxEvent(executor, eventType, payload, options)
  }

  const requestedAvailableAt = options.availableAt ?? new Date()
  const keepExisting =
    options.keep === 'earlier'
      ? existing.availableAt < requestedAvailableAt
      : existing.availableAt > requestedAvailableAt
  const availableAt = keepExisting ? existing.availableAt : requestedAvailableAt
  const [rescheduled] = await executor
    .update(outboxEvent)
    .set({ availableAt })
    .where(and(eq(outboxEvent.id, existing.id), eq(outboxEvent.status, 'pending')))
    .returning({ id: outboxEvent.id })

  if (rescheduled) {
    logger.info('Rescheduled pending outbox event', {
      id: rescheduled.id,
      eventType,
      availableAt,
    })
    return rescheduled.id
  }

  // A worker won the status transition before this row lock was acquired.
  // Preserve the requested side effect with a fresh event rather than losing it.
  return enqueueOutboxEvent(executor, eventType, payload, options)
}

/**
 * Whether a `pending` event of the type for the same subject exists other than `excludeId`,
 * matching a subject the way {@link enqueueOrReschedulePendingOutboxEvent} coalesces on it. Lets
 * the handler of a coalesced event stand down when another pending event will do its work.
 */
export async function hasOtherPendingOutboxEvent(
  executor: Pick<typeof db, 'select'>,
  eventType: string,
  coalesceOn: OutboxPayloadSubject,
  excludeId: string
): Promise<boolean> {
  const [other] = await executor
    .select({ id: outboxEvent.id })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, eventType),
        eq(outboxEvent.status, 'pending'),
        ne(outboxEvent.id, excludeId),
        sql`${outboxEvent.payload} ->> ${coalesceOn.payloadKey} = ${coalesceOn.payloadValue}`
      )
    )
    .limit(1)
  return Boolean(other)
}

/**
 * Atomically shallow-merge fields into an outbox payload. This is intended for
 * the transactional consumer of an external callback (for example a Stripe
 * webhook) that needs to acknowledge application of an operation in the same
 * transaction as its canonical state change. Callers are responsible for
 * taking their domain lock before touching the outbox row.
 */
export async function patchOutboxEventPayload(
  executor: Pick<typeof db, 'update'>,
  eventId: string,
  patch: Record<string, unknown>
): Promise<boolean> {
  const result = await executor
    .update(outboxEvent)
    .set({
      payload: sql`(coalesce(${outboxEvent.payload}::jsonb, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb)::json`,
    })
    .where(eq(outboxEvent.id, eventId))
    .returning({ id: outboxEvent.id })
  return result.length > 0
}

function pendingWithPayload(eventId: string, guard?: OutboxPayloadSubject) {
  return and(
    eq(outboxEvent.id, eventId),
    eq(outboxEvent.status, 'pending'),
    guard ? sql`${outboxEvent.payload} ->> ${guard.payloadKey} = ${guard.payloadValue}` : undefined
  )
}

/**
 * Merges fields into an event's payload only while it is still `pending`, without taking a lease.
 * For a caller that works an event's batches itself right after enqueueing it, leaving the row
 * claimable: once a worker claims it, this returns false and the caller stops, so a caller that
 * dies mid-way never strands the event behind a lease.
 */
export async function patchPendingOutboxEventPayload(
  eventId: string,
  patch: Record<string, unknown>,
  /** A payload field the row must still carry, so a stale caller cannot write over a newer pass. */
  guard?: OutboxPayloadSubject
): Promise<boolean> {
  const result = await db
    .update(outboxEvent)
    .set({
      payload: sql`(coalesce(${outboxEvent.payload}::jsonb, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb)::json`,
    })
    .where(pendingWithPayload(eventId, guard))
    .returning({ id: outboxEvent.id })
  return result.length > 0
}

/** Completes a still-`pending` event whose work the caller finished without a lease. */
export async function completePendingOutboxEvent(
  eventId: string,
  guard?: OutboxPayloadSubject
): Promise<boolean> {
  const result = await db
    .update(outboxEvent)
    .set({ status: 'completed', lastError: null, processedAt: new Date(), lockedAt: null })
    .where(pendingWithPayload(eventId, guard))
    .returning({ id: outboxEvent.id })
  return result.length > 0
}

/**
 * Adds a durable parent-operation correlation to an outbox event without
 * replacing correlations already attached by another coalesced mutation.
 */
export async function addOutboxEventSourceOperationId(
  executor: Pick<typeof db, 'update'>,
  eventId: string,
  operationId: string
): Promise<boolean> {
  const result = await executor
    .update(outboxEvent)
    .set({
      payload: sql`jsonb_set(
        coalesce(${outboxEvent.payload}::jsonb, '{}'::jsonb),
        '{sourceOperationIds}',
        case
          when coalesce(${outboxEvent.payload}::jsonb -> 'sourceOperationIds', '[]'::jsonb)
            @> jsonb_build_array(${operationId}::text)
          then coalesce(${outboxEvent.payload}::jsonb -> 'sourceOperationIds', '[]'::jsonb)
          else coalesce(${outboxEvent.payload}::jsonb -> 'sourceOperationIds', '[]'::jsonb)
            || jsonb_build_array(${operationId}::text)
        end,
        true
      )::json`,
    })
    .where(eq(outboxEvent.id, eventId))
    .returning({ id: outboxEvent.id })
  return result.length > 0
}

/** Matches both ordinary single-parent events and coalesced multi-parent events. */
export function outboxEventHasSourceOperationId(operationId: string) {
  return sql<boolean>`(
    ${outboxEvent.payload} ->> 'sourceOperationId' = ${operationId}
    or coalesce(${outboxEvent.payload}::jsonb -> 'sourceOperationIds', '[]'::jsonb)
      @> jsonb_build_array(${operationId}::text)
  )`
}

/** Runtime equivalent of `outboxEventHasSourceOperationId` for locked-row checks. */
export function outboxPayloadHasSourceOperationId(payload: unknown, operationId: string): boolean {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
  const record = payload as Record<string, unknown>
  return (
    record.sourceOperationId === operationId ||
    (Array.isArray(record.sourceOperationIds) && record.sourceOperationIds.includes(operationId))
  )
}

/** Cap on how many dead-lettered rows a single reconciler scan materializes. */
const DEAD_LETTER_SCAN_LIMIT = 100

/**
 * Return events currently in `dead_letter` for the given event types, most recently
 * dead-lettered first so the `DEAD_LETTER_SCAN_LIMIT` cap never hides a new one. Used by periodic
 * reconcilers to surface stuck work that exhausted its retries and now needs operator attention;
 * the cap keeps a runaway backlog from materializing unboundedly into memory each run.
 */
export async function findDeadLetteredEvents(
  eventTypes: string[]
): Promise<(typeof outboxEvent.$inferSelect)[]> {
  if (eventTypes.length === 0) return []
  return db
    .select()
    .from(outboxEvent)
    .where(and(eq(outboxEvent.status, 'dead_letter'), inArray(outboxEvent.eventType, eventTypes)))
    .orderBy(sql`${outboxEvent.processedAt} desc nulls last`, desc(outboxEvent.id))
    .limit(DEAD_LETTER_SCAN_LIMIT)
}

/**
 * Closes a dead-lettered event an operator has remediated by hand (or decided needs nothing):
 * it moves to `completed` and never runs again. `last_error` keeps who resolved it, why, and as
 * much of the failure it had as fits after them (callers bound the resolution so some always
 * does), so the row stays an auditable record. Only a `dead_letter` row of one of `eventTypes`
 * matches; anything else returns null untouched.
 */
export async function resolveDeadLetteredOutboxEvent(
  eventId: string,
  eventTypes: string[],
  resolution: { reason: string; resolvedBy: string }
): Promise<{ id: string; eventType: string; lastError: string | null } | null> {
  const note = `Resolved by ${resolution.resolvedBy}: ${resolution.reason}`
  const [resolved] = await db
    .update(outboxEvent)
    .set({
      status: 'completed',
      lastError: sql`left(${note} || coalesce(' | last failure: ' || ${outboxEvent.lastError}, ''), ${MAX_PERSISTED_ERROR_LENGTH})`,
      processedAt: new Date(),
      lockedAt: null,
    })
    .where(
      and(
        eq(outboxEvent.id, eventId),
        eq(outboxEvent.status, 'dead_letter'),
        inArray(outboxEvent.eventType, eventTypes)
      )
    )
    .returning({
      id: outboxEvent.id,
      eventType: outboxEvent.eventType,
      lastError: outboxEvent.lastError,
    })
  if (!resolved) return null
  logger.info('Resolved dead-lettered outbox event', {
    eventId: resolved.id,
    eventType: resolved.eventType,
    resolvedBy: resolution.resolvedBy,
    reason: resolution.reason,
  })
  return resolved
}

/**
 * Puts a dead-lettered event of one of `eventTypes` back in the queue with a fresh attempt budget,
 * due now. Only one caller wins a race to requeue it, and the queue's claim then decides who works
 * it. For a scheduled backstop that retries work it can make progress on, not for operator triage.
 */
export async function requeueDeadLetteredOutboxEvent(
  eventId: string,
  eventTypes: string[]
): Promise<boolean> {
  const result = await db
    .update(outboxEvent)
    .set({ status: 'pending', attempts: 0, availableAt: new Date(), lockedAt: null })
    .where(
      and(
        eq(outboxEvent.id, eventId),
        eq(outboxEvent.status, 'dead_letter'),
        inArray(outboxEvent.eventType, eventTypes)
      )
    )
    .returning({ id: outboxEvent.id })
  return result.length > 0
}

/** The event's current payload, read fresh rather than from the copy its handler was claimed with. */
export async function readOutboxEventPayload(
  eventId: string,
  executor: DbOrTx = db
): Promise<unknown> {
  const [row] = await executor
    .select({ payload: outboxEvent.payload })
    .from(outboxEvent)
    .where(eq(outboxEvent.id, eventId))
    .limit(1)
  return row?.payload
}

/** Statuses of an event whose side effect may still run. */
export const INFLIGHT_OUTBOX_STATUSES = ['pending', 'processing'] as const
/**
 * Statuses an event can still run from: in flight, or dead-lettered, which every operator retry
 * path resets to `pending`. A `completed` event never runs again.
 */
const RETRYABLE_OUTBOX_STATUSES = [...INFLIGHT_OUTBOX_STATUSES, 'dead_letter'] as const

/** Identifies the subject of an event by one scalar field of its JSON payload. */
export interface OutboxPayloadSubject {
  payloadKey: string
  payloadValue: string
}

function eventsForSubject(
  eventTypes: readonly string[],
  subject: OutboxPayloadSubject,
  statuses: readonly string[]
) {
  return and(
    inArray(outboxEvent.eventType, [...eventTypes]),
    inArray(outboxEvent.status, [...statuses]),
    sql`${outboxEvent.payload} ->> ${subject.payloadKey} = ${subject.payloadValue}`
  )
}

/**
 * The `pending` or `processing` events of the given types for one subject. Pass the caller's
 * transaction to read under its locks.
 */
export async function listInflightOutboxEvents(
  executor: Pick<typeof db, 'select'>,
  eventTypes: readonly string[],
  subject: OutboxPayloadSubject,
  limit?: number
): Promise<{ id: string; eventType: string; payload: unknown }[]> {
  const query = executor
    .select({ id: outboxEvent.id, eventType: outboxEvent.eventType, payload: outboxEvent.payload })
    .from(outboxEvent)
    .where(eventsForSubject(eventTypes, subject, INFLIGHT_OUTBOX_STATUSES))
  return limit === undefined ? query : query.limit(limit)
}

/**
 * Shallow-merges `patch` into the payload of every `pending`, `processing`, or `dead_letter`
 * event of the type for one subject. With `onlyIfOlderThanPatch`, naming a numeric payload key
 * that `patch` sets, an event whose own value for that key is already at least the patch's is
 * left alone, so a stale writer never overwrites a newer one. One UPDATE; nothing is read into
 * memory. Callers serialize writers for the subject with their domain lock.
 */
export async function patchRetryableOutboxEvents(
  executor: Pick<typeof db, 'update'>,
  eventType: string,
  subject: OutboxPayloadSubject,
  patch: Record<string, unknown>,
  onlyIfOlderThanPatch?: string
): Promise<number> {
  const patched = await executor
    .update(outboxEvent)
    .set({
      payload: sql`(coalesce(${outboxEvent.payload}::jsonb, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb)::json`,
    })
    .where(
      and(
        eventsForSubject([eventType], subject, RETRYABLE_OUTBOX_STATUSES),
        onlyIfOlderThanPatch
          ? sql`coalesce((${outboxEvent.payload} ->> ${onlyIfOlderThanPatch})::numeric, -1) < ${String(patch[onlyIfOlderThanPatch])}::numeric`
          : undefined
      )
    )
    .returning({ id: outboxEvent.id })
  return patched.length
}

/**
 * True when an event of the given type whose JSON payload has
 * `payload->>payloadKey === payloadValue` is still `pending` or `processing`.
 * Lets a competing writer detect that a DB→external sync is already in flight
 * for a subject and avoid clobbering the not-yet-pushed DB value.
 */
export async function hasInflightOutboxEvent(
  eventType: string,
  payloadKey: string,
  payloadValue: string
): Promise<boolean> {
  const events = await listInflightOutboxEvents(db, [eventType], { payloadKey, payloadValue }, 1)
  return events.length > 0
}

/**
 * Process a bounded batch, serving each ready event type once per round so
 * bulk maintenance cannot monopolize delivery. Each type serves its earliest
 * available events first. Safe to call concurrently from multiple workers —
 * `SELECT FOR UPDATE SKIP LOCKED` serializes claims.
 *
 * Handler groups are imported for the ready event types before any claim, so
 * import time never runs inside a handler's window or a claimed lease.
 */
export async function processOutboxEvents(
  handlerGroups: readonly LazyOutboxHandlerGroup[],
  options: { batchSize?: number; maxRuntimeMs?: number; minRemainingMs?: number } = {}
): Promise<ProcessOutboxResult> {
  const startedAt = Date.now()
  const batchSize = options.batchSize ?? 10
  const deadline = options.maxRuntimeMs ? startedAt + options.maxRuntimeMs : undefined
  const minRemainingMs = options.minRemainingMs ?? DEFAULT_HANDLER_TIMEOUT_MS + 5000
  let phase = 'reap'
  let reaped = 0
  let processed = 0
  let retried = 0
  let deadLettered = 0
  let leaseLost = 0

  try {
    reaped = await reapStuckProcessingRows()
    phase = 'discover'
    const readyTypes = await db.execute<{ eventType: string }>(readyEventTypesQuery(new Date()))
    const { handlers, eligibleTypes, unloadedEventTypes } = await resolveOutboxHandlers(
      handlerGroups,
      readyTypes.map(({ eventType }) => eventType)
    )
    let cursor = 0
    let claimed = 0

    while (claimed < batchSize && eligibleTypes.length > 0) {
      if (deadline && Date.now() + minRemainingMs > deadline) break
      if (cursor >= eligibleTypes.length) cursor = 0

      const eventType = eligibleTypes[cursor]
      const handlerTimeout = handlers[eventType]?.timeoutMs ?? DEFAULT_HANDLER_TIMEOUT_MS
      if (deadline && Date.now() + handlerTimeout + 5000 > deadline) {
        eligibleTypes.splice(cursor, 1)
        continue
      }

      phase = 'claim'
      const [event] = await claimBatch(1, eventType)
      if (!event) {
        eligibleTypes.splice(cursor, 1)
        continue
      }
      claimed++
      if (deadline && Date.now() + handlerTimeout + 5000 > deadline) {
        phase = 'release'
        await updateIfLeaseHeld(event, { status: 'pending', lockedAt: null })
        eligibleTypes.splice(cursor, 1)
        continue
      }
      cursor++
      phase = 'handle'
      const result = await runHandler(event, handlers)
      if (result === 'completed') processed++
      else if (result === 'dead_letter') deadLettered++
      else if (result === 'lease_lost') leaseLost++
      else retried++
    }

    return { processed, retried, deadLettered, leaseLost, reaped, unloadedEventTypes }
  } catch (error) {
    logger.error('Outbox processing failed', {
      phase,
      durationMs: Date.now() - startedAt,
      processed,
      retried,
      deadLettered,
      leaseLost,
      reaped,
      error: describeError(error),
    })
    throw error
  }
}

/**
 * Imports the groups that serve any ready event type and returns the types to claim this run. A
 * group whose import fails leaves its event types unclaimed: unlike a missing handler, which
 * spends an attempt and eventually dead-letters, a failed import says nothing about the events,
 * so they stay pending for a later run and are reported as `unloadedEventTypes`. Event types
 * outside every group stay eligible and reach the missing-handler path.
 */
async function resolveOutboxHandlers(
  groups: readonly LazyOutboxHandlerGroup[],
  readyEventTypes: string[]
): Promise<{
  handlers: OutboxHandlerRegistry
  eligibleTypes: string[]
  unloadedEventTypes: string[]
}> {
  const unavailableEventTypes = new Set<string>()
  const ready = new Set(readyEventTypes)
  const dueGroups = groups.filter((group) => group.events.some((eventType) => ready.has(eventType)))
  const loaded = await Promise.allSettled(dueGroups.map((group) => group.load()))
  const handlers: OutboxHandlerRegistry = {}
  for (const [index, outcome] of loaded.entries()) {
    const { events } = dueGroups[index]
    if (outcome.status === 'rejected') {
      for (const eventType of events) unavailableEventTypes.add(eventType)
      logger.error('Outbox handler module failed to load; leaving its events pending', {
        eventTypes: events,
        error: describeError(outcome.reason),
      })
      continue
    }
    for (const eventType of events) {
      const handler = outcome.value[eventType]
      if (handler) handlers[eventType] = handler
    }
  }
  return {
    handlers,
    eligibleTypes: readyEventTypes.filter((eventType) => !unavailableEventTypes.has(eventType)),
    unloadedEventTypes: readyEventTypes.filter((eventType) => unavailableEventTypes.has(eventType)),
  }
}

/**
 * Process a specific outbox event immediately after its surrounding
 * transaction commits. Safe to race with the cron worker: the claim uses
 * `FOR UPDATE SKIP LOCKED`, and non-pending rows are left alone.
 */
export async function processOutboxEventById(
  eventId: string,
  handlers: OutboxHandlerRegistry
): Promise<ProcessSingleOutboxResult> {
  const now = new Date()
  const event = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(outboxEvent)
      .where(eq(outboxEvent.id, eventId))
      .limit(1)
      .for('update', { skipLocked: true })

    if (!row) return null
    if (row.status !== 'pending') return row.status as ProcessSingleOutboxResult
    if (row.availableAt > now) return 'pending' as const

    await tx
      .update(outboxEvent)
      .set({ status: 'processing', lockedAt: now })
      .where(eq(outboxEvent.id, eventId))

    return {
      ...row,
      status: 'processing' as const,
      lockedAt: now,
    }
  })

  if (!event) {
    const [current] = await db
      .select({ status: outboxEvent.status })
      .from(outboxEvent)
      .where(eq(outboxEvent.id, eventId))
      .limit(1)
    return current ? (current.status as ProcessSingleOutboxResult) : 'not_found'
  }
  if (typeof event === 'string') return event
  return runHandler(event, handlers)
}

/**
 * Whether {@link processOutboxEvents} would find anything at `now`: a pending event the claim
 * phase may take, or a stale lease the reaper may reclaim.
 */
export async function hasDueOutboxWork(now: Date): Promise<boolean> {
  const [row] = await db.execute<{ due: boolean }>(dueOutboxWorkQuery(now))
  return row?.due === true
}

/**
 * Reaper: move `processing` rows whose worker died (stale `lockedAt`)
 * back to `pending` so another worker can pick them up. Without this,
 * a SIGKILL between claim and result-write would permanently strand
 * the row in `processing`.
 */
async function reapStuckProcessingRows(): Promise<number> {
  const stuckRows = db
    .select({ id: outboxEvent.id })
    .from(outboxEvent)
    .where(isStuckProcessing(new Date()))
    .orderBy(asc(outboxEvent.lockedAt), asc(outboxEvent.id))
    .limit(MAX_REAPED_EVENTS)
    .for('update', { skipLocked: true })
  const result = await db
    .update(outboxEvent)
    .set({ status: 'pending', lockedAt: null })
    .where(inArray(outboxEvent.id, stuckRows))
    .returning({ id: outboxEvent.id })

  if (result.length > 0) {
    logger.warn('Reaped stuck outbox processing rows', {
      count: result.length,
      thresholdMs: STUCK_PROCESSING_THRESHOLD_MS,
    })
  }
  return result.length
}

/**
 * Phase 1: claim a batch of due pending events.
 *
 * `SELECT ... FOR UPDATE SKIP LOCKED` atomically picks rows that no
 * other worker is currently looking at. We then flip those rows to
 * `processing` inside the same tx so the claim survives the lock
 * release — the status change becomes the out-of-band mutual exclusion.
 */
async function claimBatch(
  batchSize: number,
  eventType: string
): Promise<(typeof outboxEvent.$inferSelect)[]> {
  const now = new Date()
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.status, 'pending'),
          lte(outboxEvent.availableAt, now),
          eq(outboxEvent.eventType, eventType)
        )
      )
      .orderBy(asc(outboxEvent.availableAt), asc(outboxEvent.createdAt), asc(outboxEvent.id))
      .limit(batchSize)
      .for('update', { skipLocked: true })

    if (rows.length === 0) return []

    await tx
      .update(outboxEvent)
      .set({ status: 'processing', lockedAt: now })
      .where(
        inArray(
          outboxEvent.id,
          rows.map((r) => r.id)
        )
      )

    // Return rows with the claim state we just committed. `lockedAt`
    // on this object is the authoritative lease timestamp used by the
    // terminal-update lease CAS (see `runHandler`).
    return rows.map((row) => ({
      ...row,
      status: 'processing' as const,
      lockedAt: now,
    }))
  })
}

/**
 * Phase 2: invoke the handler for a claimed event, outside any DB
 * transaction, then transition the row to its terminal or retry state.
 *
 * Every terminal UPDATE is guarded by a lease CAS (`WHERE status =
 * 'processing' AND locked_at = event.lockedAt`). This defends against
 * the "slow handler + reaper" race: if our handler takes longer than
 * `STUCK_PROCESSING_THRESHOLD_MS`, the reaper will have reset the row
 * to `pending` and another worker may have reclaimed it with a fresh
 * `locked_at`. Our stale terminal write's WHERE clause won't match —
 * rowCount is 0 — and we log+skip instead of clobbering the new lease.
 */
async function runHandler(
  event: typeof outboxEvent.$inferSelect,
  handlers: OutboxHandlerRegistry
): Promise<'completed' | 'pending' | 'dead_letter' | 'lease_lost'> {
  const handler = handlers[event.eventType]

  if (!handler) {
    const reason = `No handler registered for event type '${event.eventType}'`
    logger.warn('No handler registered for outbox event type; scheduling a bounded retry', {
      eventId: event.id,
      eventType: event.eventType,
    })
    return scheduleDeferred(event, {
      outcome: 'deferred',
      reason,
    })
  }

  try {
    const handlerResult = await runHandlerWithTimeout(handler, event)
    if (handlerResult?.outcome === 'deferred') {
      return scheduleDeferred(event, handlerResult)
    }
    const updated = await updateIfLeaseHeld(event, {
      status: 'completed',
      lastError: null,
      processedAt: new Date(),
      lockedAt: null,
    })
    if (!updated) {
      logger.warn('Outbox event completion skipped — lease lost (reaped + reclaimed)', {
        eventId: event.id,
        eventType: event.eventType,
      })
      return 'lease_lost'
    }
    logger.info('Outbox event processed', {
      eventId: event.id,
      eventType: event.eventType,
      attempts: event.attempts + 1,
    })
    return 'completed'
  } catch (error) {
    if (error instanceof OutboxHandlerTimeoutError) {
      return recordTimedOutAttempt(event, error.message)
    }

    const nextAttempts = event.attempts + 1
    const isDead = error instanceof OutboxPermanentError || nextAttempts >= event.maxAttempts
    const errMsg = toPersistedHandlerError(error)

    if (isDead) {
      const updated = await updateIfLeaseHeld(event, {
        attempts: nextAttempts,
        status: 'dead_letter',
        lastError: errMsg,
        processedAt: new Date(),
        lockedAt: null,
      })
      if (!updated) {
        logger.warn('Outbox event dead-letter skipped — lease lost', {
          eventId: event.id,
          eventType: event.eventType,
        })
        return 'lease_lost'
      }
      logger.error('Outbox event dead-lettered', {
        eventId: event.id,
        eventType: event.eventType,
        attempts: nextAttempts,
        error: errMsg,
      })
      return 'dead_letter'
    }

    return scheduleRetry(event, errMsg)
  }
}

async function recordTimedOutAttempt(
  event: typeof outboxEvent.$inferSelect,
  errMsg: string
): Promise<'dead_letter' | 'lease_lost'> {
  const nextAttempts = event.attempts + 1
  const isDead = nextAttempts >= event.maxAttempts

  if (isDead) {
    const updated = await updateIfLeaseHeld(event, {
      attempts: nextAttempts,
      status: 'dead_letter',
      lastError: errMsg,
      processedAt: new Date(),
      lockedAt: null,
    })
    if (!updated) return 'lease_lost'
    logger.error('Outbox event dead-lettered after handler timeout max attempts', {
      eventId: event.id,
      eventType: event.eventType,
      attempts: nextAttempts,
      error: errMsg,
    })
    return 'dead_letter'
  }

  const updated = await updateProcessingIfLeaseHeld(event, {
    attempts: nextAttempts,
    lastError: errMsg,
    lockedAt: new Date(),
  })
  if (!updated) return 'lease_lost'

  logger.warn('Outbox event handler timed out; leaving lease for stuck-row reaper', {
    eventId: event.id,
    eventType: event.eventType,
    attempts: nextAttempts,
    reaperThresholdMs: STUCK_PROCESSING_THRESHOLD_MS,
    error: errMsg,
  })
  return 'lease_lost'
}

async function scheduleRetry(
  event: typeof outboxEvent.$inferSelect,
  errMsg: string,
  minimumBackoffMs = 0
): Promise<'pending' | 'dead_letter' | 'lease_lost'> {
  const nextAttempts = event.attempts + 1
  const isDead = nextAttempts >= event.maxAttempts

  if (isDead) {
    const updated = await updateIfLeaseHeld(event, {
      attempts: nextAttempts,
      status: 'dead_letter',
      lastError: errMsg,
      processedAt: new Date(),
      lockedAt: null,
    })
    if (!updated) {
      logger.warn('Outbox event dead-letter skipped — lease lost', {
        eventId: event.id,
        eventType: event.eventType,
      })
      return 'lease_lost'
    }
    logger.error('Outbox event dead-lettered after max attempts', {
      eventId: event.id,
      eventType: event.eventType,
      attempts: nextAttempts,
      error: errMsg,
    })
    return 'dead_letter'
  }

  const backoffMs = Math.max(
    minimumBackoffMs,
    Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** nextAttempts)
  )
  const nextAvailableAt = new Date(Date.now() + backoffMs)
  const updated = await updateIfLeaseHeld(event, {
    attempts: nextAttempts,
    status: 'pending',
    lastError: errMsg,
    availableAt: nextAvailableAt,
    lockedAt: null,
  })
  if (!updated) {
    logger.warn('Outbox event retry-schedule skipped — lease lost', {
      eventId: event.id,
      eventType: event.eventType,
    })
    return 'lease_lost'
  }
  logger.warn('Outbox event failed, scheduled retry', {
    eventId: event.id,
    eventType: event.eventType,
    attempts: nextAttempts,
    backoffMs,
    nextAvailableAt: nextAvailableAt.toISOString(),
    error: errMsg,
  })
  return 'pending'
}

async function scheduleDeferred(
  event: typeof outboxEvent.$inferSelect,
  result: DeferredOutboxHandlerResult
): Promise<'pending' | 'dead_letter' | 'lease_lost'> {
  const nextAttempts =
    result.resetAttempts && result.consumeAttempt === false
      ? 0
      : event.attempts + (result.consumeAttempt === false ? 0 : 1)
  if (result.consumeAttempt !== false && nextAttempts >= event.maxAttempts) {
    const updated = await updateIfLeaseHeld(event, {
      attempts: nextAttempts,
      status: 'dead_letter',
      lastError: result.reason,
      processedAt: new Date(),
      lockedAt: null,
    })
    if (!updated) return 'lease_lost'
    logger.error('Outbox event dead-lettered while awaiting external acknowledgement', {
      eventId: event.id,
      eventType: event.eventType,
      attempts: nextAttempts,
      reason: result.reason,
    })
    return 'dead_letter'
  }

  const backoffMs = Math.max(
    result.minimumBackoffMs ?? 0,
    Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** nextAttempts)
  )
  const nextAvailableAt = new Date(Date.now() + backoffMs)
  const updated = await updateIfLeaseHeld(event, {
    attempts: nextAttempts,
    status: 'pending',
    lastError: null,
    availableAt: nextAvailableAt,
    lockedAt: null,
  })
  if (!updated) return 'lease_lost'
  logger.info('Outbox event is awaiting external acknowledgement', {
    eventId: event.id,
    eventType: event.eventType,
    attempts: nextAttempts,
    backoffMs,
    nextAvailableAt: nextAvailableAt.toISOString(),
  })
  return 'pending'
}

async function updateProcessingIfLeaseHeld(
  event: typeof outboxEvent.$inferSelect,
  patch: {
    attempts: number
    lastError: string
    lockedAt: Date
  }
): Promise<boolean> {
  const whereClauses = [eq(outboxEvent.id, event.id), eq(outboxEvent.status, 'processing')]
  if (event.lockedAt) {
    whereClauses.push(eq(outboxEvent.lockedAt, event.lockedAt))
  }

  const result = await db
    .update(outboxEvent)
    .set(patch)
    .where(and(...whereClauses))
    .returning({ id: outboxEvent.id })

  return result.length > 0
}

function runHandlerWithTimeout(
  handler: OutboxHandler,
  event: typeof outboxEvent.$inferSelect,
  timeoutMs: number = handler.timeoutMs ?? DEFAULT_HANDLER_TIMEOUT_MS
): Promise<undefined | DeferredOutboxHandlerResult> {
  const controller = new AbortController()
  const context: OutboxEventContext = {
    eventId: event.id,
    eventType: event.eventType,
    attempts: event.attempts,
    maxAttempts: event.maxAttempts,
    signal: controller.signal,
    deadlineAt: Date.now() + timeoutMs,
    checkpointPayload: async (patch) => {
      controller.signal.throwIfAborted()
      const updated = await mergePayloadIfLeaseHeld(event, patch)
      if (!updated) {
        controller.abort()
        throw new Error(`Outbox lease lost while checkpointing event ${event.id}`)
      }
      event.payload = {
        ...(event.payload as Record<string, unknown>),
        ...patch,
      } as never
    },
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      controller.abort()
      reject(new OutboxHandlerTimeoutError(timeoutMs))
    }, timeoutMs)

    handler(event.payload, context)
      .then((value) => {
        clearTimeout(timeout)
        resolve(value ?? undefined)
      })
      .catch((err) => {
        clearTimeout(timeout)
        reject(err)
      })
  })
}

async function mergePayloadIfLeaseHeld(
  event: typeof outboxEvent.$inferSelect,
  patch: Record<string, unknown>
): Promise<boolean> {
  const whereClauses = [eq(outboxEvent.id, event.id), eq(outboxEvent.status, 'processing')]
  if (event.lockedAt) {
    whereClauses.push(eq(outboxEvent.lockedAt, event.lockedAt))
  }

  const result = await db
    .update(outboxEvent)
    .set({
      payload: sql`(coalesce(${outboxEvent.payload}::jsonb, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb)::json`,
    })
    .where(and(...whereClauses))
    .returning({ id: outboxEvent.id })

  return result.length > 0
}

/**
 * Conditional terminal update scoped to the lease acquired at claim
 * time. Returns true if the UPDATE affected a row, false if the row's
 * lease was revoked (reaped, reclaimed by another worker). Callers
 * treat `false` as a "lease lost" signal and skip without retrying —
 * the newer owner is responsible for the row now.
 */
async function updateIfLeaseHeld(
  event: typeof outboxEvent.$inferSelect,
  patch: {
    status: 'completed' | 'pending' | 'dead_letter'
    attempts?: number
    lastError?: string | null
    availableAt?: Date
    lockedAt: Date | null
    processedAt?: Date | null
  }
): Promise<boolean> {
  const whereClauses = [eq(outboxEvent.id, event.id), eq(outboxEvent.status, 'processing')]
  if (event.lockedAt) {
    whereClauses.push(eq(outboxEvent.lockedAt, event.lockedAt))
  }

  const result = await db
    .update(outboxEvent)
    .set(patch)
    .where(and(...whereClauses))
    .returning({ id: outboxEvent.id })

  return result.length > 0
}
