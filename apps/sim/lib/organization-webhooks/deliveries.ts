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
 * failing endpoint's backoff instead of cutting it short. Callers hold the endpoint row lock,
 * which serializes the writers of one endpoint's drain.
 */
export async function enqueueEndpointDrainTx(tx: DbTransaction, endpointId: string): Promise<void> {
  await enqueueOrReschedulePendingOutboxEvent(
    tx,
    ORGANIZATION_WEBHOOK_DRAIN_EVENT,
    { endpointId },
    { coalesceOn: { payloadKey: 'endpointId', payloadValue: endpointId } }
  )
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
  const organizationId = rows[0]?.organizationId
  const endpointIds = rows.flatMap(({ endpointId }) => (endpointId ? [endpointId] : []))
  if (!organizationId || endpointIds.length === 0) return 0
  if (!(await isOrganizationWebhooksEntitled(organizationId))) {
    logger.info('Skipped organization webhook fan-out for an organization without the plan', {
      eventId,
      organizationId,
    })
    return 0
  }

  const now = new Date()
  return db.transaction(async (tx) => {
    const locked = await tx
      .select({ id: organizationWebhookEndpoint.id })
      .from(organizationWebhookEndpoint)
      .where(
        and(
          inArray(organizationWebhookEndpoint.id, endpointIds),
          eq(organizationWebhookEndpoint.status, 'active')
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
