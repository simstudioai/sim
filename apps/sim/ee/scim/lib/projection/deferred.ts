/**
 * Projection a group write leaves for after its commit.
 *
 * A write that moves thousands of people into or out of a mapped group cannot project them all in
 * its own transaction: that transaction holds the organization lock, and every sign-in, invitation
 * and directory write in the organization would wait on it and time out. The write commits its
 * membership with its first batch projected, and records the rest here, in the same commit. The
 * rest is then projected a batch per transaction, each holding the organization lock only for its
 * batch: first by the request that made the write, then by the outbox worker.
 *
 * The request works the event without leasing it: it saves its place only while the event is
 * still pending, and stops as soon as a worker has claimed it. A request that dies or runs out of
 * time therefore leaves the event claimable, and the worker picks it up once its short head start
 * has passed, with no stuck lease to wait out.
 *
 * Projection reads committed membership under the lock, so a batch run late, twice, or after a
 * later write to the same people still lands on what the directory says now. The batches run on
 * the main pool, as background work: they must never hold the directory pool's few connections
 * that admissions wait on. A connection switched off, or an organization whose entitlement lapsed,
 * is projected withdraw-only: everyone it removed still loses access; nobody gains any.
 */

import { db } from '@sim/db'
import { outboxEvent, scimConnection } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import {
  completePendingOutboxEvent,
  continueOutboxHandler,
  enqueueOutboxEvent,
  type OutboxHandler,
  OutboxPermanentError,
  patchPendingOutboxEventPayload,
  requeueDeadLetteredOutboxEvent,
  withOutboxHandlerTimeout,
} from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'
import { isScimEntitledForOrganization } from '@/ee/scim/lib/entitlement'
import { SCIM_DEFERRED_PROJECTION_EVENT } from '@/ee/scim/lib/projection/events'
import {
  PROJECTION_BATCH_SIZE,
  type ProjectionMode,
  reconcileUsersProjectionWithin,
} from '@/ee/scim/lib/projection/reconcile-user'

const logger = createLogger('ScimDeferredProjection')

/** How long the request keeps projecting before it answers the directory. */
const REQUEST_BUDGET_MS = 10_000
/**
 * How long the worker waits before taking an event the request may still be working. Longer than
 * the request's budget plus a batch; a request that died is picked up on the worker's next tick.
 */
const REQUEST_HEAD_START_MS = 15_000
/**
 * A worker run's soft budget, after which no batch is started, and its hard timeout, well past
 * the budget plus one worst-case batch (a 5s organization lock wait, then each person's own lock
 * waits). A run that outran the hard timeout would leave the event to the outbox's stuck-lease
 * reaper, ten minutes later, so it must never be reached in practice.
 */
const WORKER_BUDGET_MS = 110_000
const WORKER_TIMEOUT_MS = 300_000
/**
 * The longest one batch keeps taking on people while it holds the organization lock exclusively.
 * Every sign-in and admission in the organization queues behind it, and PostgreSQL also queues new
 * shared requests behind an exclusive one still waiting, so the hold is bounded by time, not just
 * headcount, however slow each person is under load.
 */
const BATCH_MAX_HOLD_MS = 200
/** A pause between batches, so the requests queued behind one are served before the next. */
const BATCH_YIELD_MS = 20

/**
 * How often the request saves its place. Each save also tells it whether the worker has taken
 * over; a batch redone after a lost save changes nothing.
 */
const REQUEST_CHECKPOINT_INTERVAL_MS = 1_000

/** How often a worker run saves its place. A batch redone after a lost save changes nothing. */
const WORKER_CHECKPOINT_INTERVAL_MS = 5_000

const payloadSchema = z.object({
  connectionId: z.string().min(1),
  organizationId: z.string().min(1),
  /** In projection order: everyone who may lose access comes before everyone who may gain it. */
  scimUserIds: z.array(z.string().min(1)),
  /** How many of `scimUserIds`, from the start, may lose access. */
  losing: z.number().int().min(0).default(0),
  /** How many of `scimUserIds` are already projected. */
  projected: z.number().int().min(0).default(0),
  /** People whose projection failed on this pass, retried, losers first, once the rest are done. */
  failedLosing: z.array(z.string().min(1)).default([]),
  failedGaining: z.array(z.string().min(1)).default([]),
  /** Counts the event's passes, so a save from an earlier one never lands on a later one. */
  pass: z.number().int().min(0).default(0),
})

type DeferredProjection = z.infer<typeof payloadSchema>
type Progress = Pick<DeferredProjection, 'projected' | 'failedLosing' | 'failedGaining'>

/**
 * What projection may do for a connection now: everything while it is active and its organization
 * entitled, otherwise only withdraw, so a directory that can no longer grant still takes back
 * what it removed.
 */
export async function projectionModeFor(
  connectionId: string,
  organizationId: string
): Promise<ProjectionMode> {
  const [connection] = await db
    .select({ status: scimConnection.status })
    .from(scimConnection)
    .where(
      and(eq(scimConnection.id, connectionId), eq(scimConnection.organizationId, organizationId))
    )
    .limit(1)
  if (connection?.status !== 'active') return 'withdraw-only'
  return (await isScimEntitledForOrganization(organizationId)) ? 'full' : 'withdraw-only'
}

interface BatchOutcome {
  /** How many of the batch, from its start, were attempted; the rest keep their place. */
  tried: number
  succeeded: number
  failed: string[]
}

/**
 * Projects one batch, in one transaction that stops taking on people once it has held the
 * organization lock for {@link BATCH_MAX_HOLD_MS}; those left keep their place for the next
 * batch. A person who fails, or whose own locks are busy, is rolled back alone and ends the batch;
 * everyone before them commits, and they are retried after the rest. Only a batch that cannot
 * commit at all is projected again a person per transaction. Past `stopAt` nobody else is tried,
 * so contention cannot run a pass into its hard timeout.
 */
async function projectBatch(
  params: { connectionId: string; organizationId: string; mode: ProjectionMode },
  scimUserIds: string[],
  stopAt: number
): Promise<BatchOutcome> {
  try {
    const batch = await reconcileUsersProjectionWithin({
      ...params,
      scimUserIds,
      maxHoldMs: BATCH_MAX_HOLD_MS,
    })
    return {
      tried: batch.projected + (batch.failed ? 1 : 0),
      succeeded: batch.projected,
      failed: batch.failed ? [batch.failed] : [],
    }
  } catch (batchError) {
    logger.warn('Deferred SCIM projection batch failed; projecting it one person at a time', {
      organizationId: params.organizationId,
      error: getErrorMessage(batchError),
    })
  }
  const outcome: BatchOutcome = { tried: 0, succeeded: 0, failed: [] }
  for (const scimUserId of scimUserIds) {
    if (Date.now() >= stopAt) break
    outcome.tried++
    try {
      const single = await reconcileUsersProjectionWithin({
        ...params,
        scimUserIds: [scimUserId],
        maxHoldMs: BATCH_MAX_HOLD_MS,
      })
      if (single.failed) throw new Error('The directory user could not be projected')
      outcome.succeeded++
    } catch (error) {
      logger.warn('Deferred SCIM projection failed for a directory user', {
        organizationId: params.organizationId,
        scimUserId,
        error: getErrorMessage(error),
      })
      outcome.failed.push(scimUserId)
    }
  }
  return outcome
}

interface PassResult extends Progress {
  /** `done`: every person tried; `paused`: out of time; `yielded`: someone else owns the event now. */
  state: 'done' | 'paused' | 'yielded'
  succeeded: number
  advanced: number
}

/**
 * Works the event from where it stands until done or `stopAt`, saving its place through `save`,
 * which answers false once the caller no longer owns the event.
 */
async function runPass(
  payload: DeferredProjection,
  options: {
    stopAt: number
    checkpointIntervalMs: number
    save: (progress: Progress) => Promise<boolean>
  }
): Promise<PassResult> {
  const { connectionId, organizationId, scimUserIds, losing } = payload
  const mode = await projectionModeFor(connectionId, organizationId)
  const progress: Progress = {
    projected: payload.projected,
    failedLosing: [...payload.failedLosing],
    failedGaining: [...payload.failedGaining],
  }
  const result = (state: PassResult['state']): PassResult => ({
    ...progress,
    state,
    succeeded,
    advanced: progress.projected - payload.projected,
  })
  let succeeded = 0
  let savedAt = Date.now()

  while (progress.projected < scimUserIds.length) {
    if (Date.now() >= options.stopAt) {
      return result((await options.save(progress)) ? 'paused' : 'yielded')
    }
    const start = progress.projected
    const batch = scimUserIds.slice(start, start + PROJECTION_BATCH_SIZE)
    if (start > payload.projected) await sleep(BATCH_YIELD_MS)
    const outcome = await projectBatch(
      { connectionId, organizationId, mode },
      batch,
      options.stopAt
    )
    for (const scimUserId of outcome.failed) {
      if (start + batch.indexOf(scimUserId) < losing) {
        logger.error('A directory user removed from a mapped group still holds its access', {
          organizationId,
          scimUserId,
        })
        progress.failedLosing.push(scimUserId)
      } else {
        progress.failedGaining.push(scimUserId)
      }
    }
    progress.projected += outcome.tried
    succeeded += outcome.succeeded
    if (Date.now() - savedAt >= options.checkpointIntervalMs) {
      if (!(await options.save(progress))) return result('yielded')
      savedAt = Date.now()
    }
  }
  return result((await options.save(progress)) ? 'done' : 'yielded')
}

/** The pass that follows one that left failures: only those people, losers first. */
function retryOfFailures(progress: Progress & { pass: number }) {
  return {
    pass: progress.pass + 1,
    scimUserIds: [...progress.failedLosing, ...progress.failedGaining],
    losing: progress.failedLosing.length,
    projected: 0,
    failedLosing: [],
    failedGaining: [],
  }
}

const deferredProjectionHandler: OutboxHandler<unknown> = async (rawPayload, context) => {
  const parsed = payloadSchema.safeParse(rawPayload)
  if (!parsed.success) throw new OutboxPermanentError('Invalid deferred SCIM projection payload')
  let payload = parsed.data
  /** Everyone was tried before; this attempt retries only those who failed, losers first. */
  if (payload.projected >= payload.scimUserIds.length) {
    payload = { ...payload, ...retryOfFailures(payload) }
    await context.checkpointPayload(retryOfFailures(parsed.data))
  }
  const pass = await runPass(payload, {
    stopAt: Date.now() + WORKER_BUDGET_MS,
    checkpointIntervalMs: WORKER_CHECKPOINT_INTERVAL_MS,
    save: async (progress) => {
      await context.checkpointPayload({ ...progress })
      return true
    },
  })
  if (pass.state !== 'done') {
    /** A run that moved nobody spends an attempt, so a failure that blocks everyone dead-letters. */
    if (pass.advanced === 0) throw new Error('Deferred SCIM projection made no progress')
    /** Someone was projected, so the attempts spent on earlier failures are forgiven. */
    return {
      ...continueOutboxHandler('Continuing deferred SCIM projection'),
      ...(pass.succeeded > 0 ? { resetAttempts: true } : {}),
    }
  }
  const failed = pass.failedLosing.length + pass.failedGaining.length
  if (failed > 0) {
    await context.checkpointPayload(retryOfFailures({ ...pass, pass: payload.pass }))
    throw new Error(`Deferred SCIM projection failed for ${failed} directory users`)
  }
}

export const scimProjectionOutboxHandlers = {
  [SCIM_DEFERRED_PROJECTION_EVENT]: withOutboxHandlerTimeout(
    deferredProjectionHandler,
    WORKER_TIMEOUT_MS
  ),
} as const

/** Records, in the writer's transaction, the users it leaves to project after commit. */
export function deferUsersProjectionTx(
  tx: DbTransaction,
  params: Pick<DeferredProjection, 'connectionId' | 'organizationId' | 'scimUserIds' | 'losing'>
): Promise<string> {
  return enqueueOutboxEvent(
    tx,
    SCIM_DEFERRED_PROJECTION_EVENT,
    { ...params, pass: 0 },
    {
      availableAt: new Date(Date.now() + REQUEST_HEAD_START_MS),
    }
  )
}

/**
 * Projects a committed write's deferred users now, for as long as the request can wait, without
 * leasing the event. Whatever is left, or failed, stays pending for the outbox worker; the write
 * has committed either way, so this never throws.
 */
export async function projectDeferredUsersNow(eventId: string): Promise<void> {
  try {
    const [event] = await db
      .select({ status: outboxEvent.status, payload: outboxEvent.payload })
      .from(outboxEvent)
      .where(eq(outboxEvent.id, eventId))
      .limit(1)
    if (event?.status !== 'pending') return
    const parsed = payloadSchema.safeParse(event.payload)
    if (!parsed.success) return
    const thisPass = { payloadKey: 'pass', payloadValue: String(parsed.data.pass) }
    const pass = await runPass(parsed.data, {
      stopAt: Date.now() + REQUEST_BUDGET_MS,
      checkpointIntervalMs: REQUEST_CHECKPOINT_INTERVAL_MS,
      save: (progress) => patchPendingOutboxEventPayload(eventId, { ...progress }, thisPass),
    })
    const failed = pass.failedLosing.length + pass.failedGaining.length
    if (pass.state === 'done' && failed === 0) {
      await completePendingOutboxEvent(eventId, thisPass)
    }
  } catch (error) {
    logger.warn('Deferred SCIM projection left to the outbox worker', {
      eventId,
      error: getErrorMessage(error),
    })
  }
}

/** Dead-lettered projections put back per sweep, so a backlog drains a few at a time. */
const DEAD_LETTERS_PER_SWEEP = 10

/**
 * The scheduled pass's backstop for deferred projections that exhausted their retries: the ones
 * dead-lettered longest ago are reported at error level and put back in the queue with a fresh
 * attempt budget, for the outbox worker to work through the same claim and passes as any other.
 * One that dead-letters again goes to the back of the line, so no event starves another.
 */
export async function recoverDeadLetteredProjections(): Promise<{ requeued: number }> {
  const events = await db
    .select({ id: outboxEvent.id, payload: outboxEvent.payload, lastError: outboxEvent.lastError })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, SCIM_DEFERRED_PROJECTION_EVENT),
        eq(outboxEvent.status, 'dead_letter')
      )
    )
    .orderBy(asc(outboxEvent.processedAt), asc(outboxEvent.id))
    .limit(DEAD_LETTERS_PER_SWEEP)
  let requeued = 0
  for (const event of events) {
    const parsed = payloadSchema.safeParse(event.payload)
    logger.error('A deferred SCIM projection exhausted its retries; queueing it again', {
      eventId: event.id,
      organizationId: parsed.success ? parsed.data.organizationId : undefined,
      lastError: event.lastError,
    })
    if (await requeueDeadLetteredOutboxEvent(event.id, [SCIM_DEFERRED_PROJECTION_EVENT])) {
      requeued++
    }
  }
  return { requeued }
}
