import { organizationWebhookDelivery, outboxEvent } from '@sim/db/schema'
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import { ORGANIZATION_WEBHOOK_DELIVER_EVENT } from '@/lib/organization-webhooks/events'

/**
 * While an endpoint is failing, it gets one attempt per this interval: other deliveries wait
 * instead of each spending up to the attempt timeout on a dead endpoint in the shared worker.
 */
export const FAILING_ENDPOINT_PROBE_INTERVAL_MS = 60_000

/**
 * Makes an endpoint's pending deliveries due by `dueAt`, both the delivery rows and their outbox
 * rows: every one of them once the endpoint recovers, or only the oldest, the next probe, when
 * the previous probe ended while the endpoint is still failing. A delivery already due sooner is
 * left alone, and so is one whose attempt is running. Takes a transaction so a delivery's schedule
 * and its outbox row's always move together.
 */
export async function bringPendingDeliveriesForwardTx(
  tx: DbTransaction,
  endpointId: string,
  dueAt: Date,
  scope: 'all' | 'oldest'
): Promise<void> {
  const pending = and(
    eq(organizationWebhookDelivery.endpointId, endpointId),
    eq(organizationWebhookDelivery.status, 'pending')
  )
  const selected = tx
    .select({ id: organizationWebhookDelivery.id })
    .from(organizationWebhookDelivery)
    .where(pending)
    .orderBy(asc(organizationWebhookDelivery.createdAt), asc(organizationWebhookDelivery.id))
  const due = sql`${dueAt.toISOString()}::timestamp`
  const moved = await tx
    .update(organizationWebhookDelivery)
    .set({ nextAttemptAt: dueAt })
    .where(
      and(
        inArray(organizationWebhookDelivery.id, scope === 'oldest' ? selected.limit(1) : selected),
        or(
          isNull(organizationWebhookDelivery.nextAttemptAt),
          sql`${organizationWebhookDelivery.nextAttemptAt} > ${due}`
        )
      )
    )
    .returning({ id: organizationWebhookDelivery.id })
  if (moved.length === 0) return
  await tx
    .update(outboxEvent)
    .set({ availableAt: dueAt })
    .where(
      and(
        inArray(
          outboxEvent.id,
          moved.map(({ id }) => `${ORGANIZATION_WEBHOOK_DELIVER_EVENT}:${id}`)
        ),
        eq(outboxEvent.status, 'pending'),
        sql`${outboxEvent.availableAt} > ${due}`
      )
    )
}

/** Makes the endpoint's oldest pending delivery its next probe, due within the probe interval. */
export function scheduleNextProbeTx(
  tx: DbTransaction,
  endpointId: string,
  now: Date
): Promise<void> {
  return bringPendingDeliveriesForwardTx(
    tx,
    endpointId,
    new Date(now.getTime() + FAILING_ENDPOINT_PROBE_INTERVAL_MS),
    'oldest'
  )
}
