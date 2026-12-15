import { db } from '@sim/db'
import { outboxEvent, subscription, usageLog } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, eq, inArray, lt, ne, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { USAGE_PERIOD_RESTATEMENT_EVENT_TYPE } from '@/lib/billing/usage-period-restatement-event'
import {
  continueOutboxHandler,
  enqueueOutboxEvent,
  type OutboxHandler,
} from '@/lib/core/outbox/service'
import type { DbOrTx } from '@/lib/db/types'

const logger = createLogger('UsagePeriodRestatement')

const RESTATEMENT_BATCH_SIZE = 2_000
/** Well inside the outbox's handler timeout, so a pass yields between batches instead of timing out. */
const RESTATEMENT_PASS_BUDGET_MS = 45_000
const REPEAT_PASS_INTERVAL_MS = 6 * 60 * 60 * 1000
/** Puts the last pass inside the hour cycle close waits after a period ends. */
const FINAL_PASS_DELAY_MS = 30 * 60 * 1000
/** How far a pass looks back before the previous one, for rows that were still uncommitted then. */
const PASS_OVERLAP_MS = 60 * 60 * 1000

const restatementPayloadSchema = z.object({
  subscriptionId: z.string().min(1),
  organizationId: z.string().min(1),
  periodStart: z.string().datetime(),
  periodEnd: z.string().datetime(),
  /** Creation time to resume from, as PostgreSQL prints it: a `Date` would drop its microseconds. */
  createdFrom: z.string().min(1),
})

type RestatementPayload = z.infer<typeof restatementPayloadSchema>

/**
 * Keeps an organization's usage counted when its contract moves from a reporting period onto
 * Stripe's. A reporting period counts ledger rows by creation time, whatever period they are
 * stamped with; a Stripe period counts the rows stamped with exactly its bounds, so the rows
 * already recorded must be restamped or they drop out of the limit and every invoice.
 *
 * A run bills to the period it was admitted under, and one paused for approval can resume days
 * later, so the event repeats until the period ends to move what such runs go on recording.
 */
export async function enqueueUsagePeriodRestatement(
  tx: DbOrTx,
  target: { subscriptionId: string; organizationId: string; period: { start: Date; end: Date } }
): Promise<void> {
  const payload: RestatementPayload = {
    subscriptionId: target.subscriptionId,
    organizationId: target.organizationId,
    periodStart: target.period.start.toISOString(),
    periodEnd: target.period.end.toISOString(),
    createdFrom: target.period.start.toISOString(),
  }
  await enqueueOutboxEvent(tx, USAGE_PERIOD_RESTATEMENT_EVENT_TYPE, payload)
}

type BatchResult = { status: 'more'; createdFrom: string } | { status: 'caught-up' | 'stopped' }

/**
 * Restamps one batch. Restamped rows stop matching, so resuming from the last creation time
 * inclusively always advances, even through rows that share it.
 */
async function restateBatch(payload: RestatementPayload): Promise<BatchResult> {
  const periodStart = new Date(payload.periodStart)
  const periodEnd = new Date(payload.periodEnd)
  return db.transaction(async (tx) => {
    // Share-locked so neither the period nor its close marker moves while the batch commits.
    const [payer] = await tx
      .select({
        periodStart: subscription.periodStart,
        periodEnd: subscription.periodEnd,
        closedThrough: subscription.lastClosedPeriodStart,
      })
      .from(subscription)
      .where(eq(subscription.id, payload.subscriptionId))
      .for('share')
      .limit(1)
    // Once Stripe moves the bounds inside this period, rows stamped with the new ones are right.
    const isCurrentPeriod =
      payer?.periodStart?.getTime() === periodStart.getTime() &&
      payer.periodEnd?.getTime() === periodEnd.getTime()
    const hasRolledOver = Boolean(payer?.periodStart && payer.periodStart >= periodEnd)
    const isSettled = Boolean(payer?.closedThrough && payer.closedThrough >= periodEnd)
    if (isSettled || !(isCurrentPeriod || hasRolledOver)) {
      logger.warn('Stopped restating a usage period that is no longer open', {
        subscriptionId: payload.subscriptionId,
        organizationId: payload.organizationId,
        periodEnd: payload.periodEnd,
        isSettled,
      })
      return { status: 'stopped' }
    }

    const [batch] = await tx.execute<{ size: number; last_created_at: string | null }>(sql`
      WITH batch AS MATERIALIZED (
        SELECT ${usageLog.id}, ${usageLog.createdAt}
        FROM ${usageLog}
        WHERE ${eq(usageLog.billingEntityType, 'organization')}
          AND ${eq(usageLog.billingEntityId, payload.organizationId)}
          AND ${usageLog.createdAt} >= ${payload.createdFrom}::timestamp
          AND ${lt(usageLog.createdAt, periodEnd)}
          AND ${or(ne(usageLog.billingPeriodStart, periodStart), ne(usageLog.billingPeriodEnd, periodEnd))}
        ORDER BY ${usageLog.createdAt}
        LIMIT ${RESTATEMENT_BATCH_SIZE}
        FOR UPDATE
      ), restated AS (
        UPDATE ${usageLog}
        SET billing_period_start = ${sql.param(periodStart, usageLog.billingPeriodStart)},
            billing_period_end = ${sql.param(periodEnd, usageLog.billingPeriodEnd)}
        FROM batch
        WHERE ${usageLog.id} = batch.id
      )
      SELECT count(*)::int AS size, max(created_at)::text AS last_created_at FROM batch
    `)
    return batch.size === RESTATEMENT_BATCH_SIZE && batch.last_created_at
      ? { status: 'more', createdFrom: batch.last_created_at }
      : { status: 'caught-up' }
  })
}

/**
 * Restates everything still waiting for a subscription. A cancellation settles the period for good
 * and bills its final invoice from the restamped rows, so it runs this before claiming the period.
 */
export async function finishUsagePeriodRestatement(subscriptionId: string): Promise<void> {
  const events = await db
    .select({ payload: outboxEvent.payload })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, USAGE_PERIOD_RESTATEMENT_EVENT_TYPE),
        inArray(outboxEvent.status, ['pending', 'processing', 'dead_letter']),
        sql`${outboxEvent.payload} ->> 'subscriptionId' = ${subscriptionId}`
      )
    )
  for (const event of events) {
    let payload = restatementPayloadSchema.parse(event.payload)
    let result = await restateBatch(payload)
    while (result.status === 'more') {
      payload = { ...payload, createdFrom: result.createdFrom }
      result = await restateBatch(payload)
    }
  }
}

const restateUsagePeriod: OutboxHandler<unknown> = async (rawPayload, context) => {
  const payload = restatementPayloadSchema.parse(rawPayload)
  const passStartedAt = Date.now()
  let createdFrom = payload.createdFrom
  let result: BatchResult
  do {
    result = await restateBatch({ ...payload, createdFrom })
    if (result.status === 'more') createdFrom = result.createdFrom
  } while (
    result.status === 'more' &&
    Date.now() - passStartedAt < RESTATEMENT_PASS_BUDGET_MS &&
    !context.signal.aborted
  )
  if (result.status === 'more') {
    await context.checkpointPayload({ createdFrom })
    return continueOutboxHandler('Continuing bounded usage period restatement')
  }

  const periodEnd = new Date(payload.periodEnd).getTime()
  if (result.status === 'stopped' || passStartedAt >= periodEnd) return
  const nextPassFrom = Math.max(
    passStartedAt - PASS_OVERLAP_MS,
    new Date(payload.periodStart).getTime()
  )
  await context.checkpointPayload({ createdFrom: new Date(nextPassFrom).toISOString() })
  return {
    ...continueOutboxHandler(
      'Waiting for runs admitted under the reporting period',
      Math.min(REPEAT_PASS_INTERVAL_MS, periodEnd + FINAL_PASS_DELAY_MS - passStartedAt)
    ),
    // Failures that each recovered must not add up to a dead letter over a year of passes.
    resetAttempts: true,
  }
}

export const usagePeriodRestatementOutboxHandlers = {
  [USAGE_PERIOD_RESTATEMENT_EVENT_TYPE]: restateUsagePeriod,
} as const
