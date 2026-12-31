import { db } from '@sim/db'
import {
  organizationWebhookDelivery,
  organizationWebhookEndpoint,
  organizationWebhookEvent,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { enqueueOrReschedulePendingOutboxEvent } from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'
import { isOrganizationWebhooksEntitled } from '@/lib/organization-webhooks/entitlement'
import { ORGANIZATION_WEBHOOK_DRAIN_EVENT } from '@/lib/organization-webhooks/events'

const logger = createLogger('OrganizationWebhookDeliveries')

/** How long a delivery keeps retrying after it is created. */
const DELIVERY_WINDOW_MS = 24 * 60 * 60_000

type DeliveryExecutor = Pick<typeof db, 'update'>

/** When a delivery created at `from` stops retrying. */
export function deliveryWindowEnd(from: Date): Date {
  return new Date(from.getTime() + DELIVERY_WINDOW_MS)
}

/**
 * Makes sure the endpoint's drain will run, in the transaction that queued work for it. A drain
 * still pending is reused rather than duplicated and keeps its time, so new work waits out a
 * failing endpoint's backoff instead of cutting it short; `now` cuts it short instead, for a
 * change that makes the backoff moot. Callers hold the endpoint row lock, which serializes the
 * writers of one endpoint's drain.
 */
export async function enqueueEndpointDrainTx(
  tx: DbTransaction,
  endpointId: string,
  options: { now?: boolean } = {}
): Promise<void> {
  await enqueueOrReschedulePendingOutboxEvent(
    tx,
    ORGANIZATION_WEBHOOK_DRAIN_EVENT,
    { endpointId },
    {
      coalesceOn: { payloadKey: 'endpointId', payloadValue: endpointId },
      ...(options.now ? { keep: 'earlier' as const } : {}),
    }
  )
}

/**
 * Makes the endpoint's queue go out on the next run, after a URL change that may have fixed it:
 * every pending delivery waiting on a retry (in practice only the queue's head) becomes due now,
 * and so does the drain. Callers hold the endpoint row lock.
 */
export async function restartEndpointQueueTx(
  tx: DbTransaction,
  endpointId: string,
  now: Date
): Promise<void> {
  await tx
    .update(organizationWebhookDelivery)
    .set({ nextAttemptAt: now })
    .where(
      and(
        eq(organizationWebhookDelivery.endpointId, endpointId),
        eq(organizationWebhookDelivery.status, 'pending'),
        sql`${organizationWebhookDelivery.nextAttemptAt} > ${now.toISOString()}::timestamp`
      )
    )
  await enqueueEndpointDrainTx(tx, endpointId, { now: true })
}

/**
 * Cancels every pending delivery to an endpoint that is no longer active. Callers hold the
 * endpoint row lock first, the same order the drain takes them in.
 */
export async function cancelPendingDeliveriesTx(
  executor: DeliveryExecutor,
  endpointId: string,
  now: Date
): Promise<void> {
  await executor
    .update(organizationWebhookDelivery)
    .set({ status: 'cancelled', nextAttemptAt: null, completedAt: now })
    .where(
      and(
        eq(organizationWebhookDelivery.endpointId, endpointId),
        eq(organizationWebhookDelivery.status, 'pending')
      )
    )
}

/**
 * Queues one delivery per active endpoint subscribed to the event, and each endpoint's drain,
 * unless the organization's plan no longer includes webhooks. A replay inserts nothing, because
 * each event has at most one fan-out delivery per endpoint. Returns how many deliveries it
 * created.
 */
export async function fanOutOrganizationWebhookEvent(eventId: string): Promise<number> {
  const rows = await db
    .select({
      organizationId: organizationWebhookEvent.organizationId,
      type: organizationWebhookEvent.type,
      createdAt: organizationWebhookEvent.createdAt,
      endpointId: organizationWebhookEndpoint.id,
    })
    .from(organizationWebhookEvent)
    .leftJoin(
      organizationWebhookEndpoint,
      and(
        eq(organizationWebhookEndpoint.organizationId, organizationWebhookEvent.organizationId),
        eq(organizationWebhookEndpoint.status, 'active'),
        sql`${organizationWebhookEvent.type} = any(${organizationWebhookEndpoint.eventTypes})`
      )
    )
    .where(eq(organizationWebhookEvent.id, eventId))
  const event = rows[0]
  const organizationId = event?.organizationId
  const endpointIds = rows.flatMap(({ endpointId }) => (endpointId ? [endpointId] : []))
  if (!event || !organizationId || endpointIds.length === 0) return 0
  if (!(await isOrganizationWebhooksEntitled(organizationId))) {
    logger.info('Skipped organization webhook fan-out for an organization without the plan', {
      eventId,
      organizationId,
    })
    return 0
  }

  const now = new Date()
  return db.transaction(async (tx) => {
    // The subscription is checked again in the locking read: a row changed while this waited for
    // its lock is re-evaluated as it now is, so an endpoint that unsubscribed or was turned off
    // in the meantime gets nothing.
    const locked = await tx
      .select({ id: organizationWebhookEndpoint.id })
      .from(organizationWebhookEndpoint)
      .where(
        and(
          inArray(organizationWebhookEndpoint.id, endpointIds),
          eq(organizationWebhookEndpoint.status, 'active'),
          sql`${event.type} = any(${organizationWebhookEndpoint.eventTypes})`
        )
      )
      .orderBy(asc(organizationWebhookEndpoint.id))
      .for('no key update')
    if (locked.length === 0) return 0
    const created = await tx
      .insert(organizationWebhookDelivery)
      .values(
        locked.map(({ id: endpointId }) => ({
          id: generateId(),
          eventId,
          endpointId,
          organizationId,
          eventCreatedAt: event.createdAt,
          nextAttemptAt: now,
          expiresAt: deliveryWindowEnd(now),
        }))
      )
      .onConflictDoNothing()
      .returning({ endpointId: organizationWebhookDelivery.endpointId })
    for (const { endpointId } of created) await enqueueEndpointDrainTx(tx, endpointId)
    return created.length
  })
}
