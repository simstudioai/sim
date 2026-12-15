import { db } from '@sim/db'
import { organizationWebhookDelivery, organizationWebhookEvent } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, asc, eq, gt, inArray, lt, notExists, notInArray, sql } from 'drizzle-orm'

const logger = createLogger('OrganizationWebhookRetention')

/** How long events and their deliveries stay readable and redeliverable. */
const ORGANIZATION_WEBHOOK_RETENTION_MS = 30 * 24 * 60 * 60_000
/** Most events deleted per maintenance run; a larger backlog drains over later runs. */
const PRUNE_BATCH_SIZE = 1_000

/**
 * Deletes one oldest-first batch of events older than the retention window, with their
 * deliveries. An event with a delivery still pending inside its window, such as a recent
 * redelivery, is kept until that delivery settles; one pending past its window, whose drain never
 * came back to it, no longer holds the event. The batch is drawn from events that look deletable,
 * then locked and checked again in a later statement, which sees every redelivery committed before
 * the lock; one inserted after it waits on the lock and then finds its event gone. Overlapping
 * runs skip each other's locked rows.
 */
export async function pruneOrganizationWebhookHistory(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - ORGANIZATION_WEBHOOK_RETENTION_MS)
  const pruned = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('statement_timeout', '10000', true)`)
    const pendingInWindow = (eventId: typeof organizationWebhookEvent.id) =>
      tx
        .select({ id: organizationWebhookDelivery.id })
        .from(organizationWebhookDelivery)
        .where(
          and(
            eq(organizationWebhookDelivery.eventId, eventId),
            eq(organizationWebhookDelivery.status, 'pending'),
            gt(organizationWebhookDelivery.expiresAt, now)
          )
        )
    // Only events already deletable count toward the batch, so old events still held by a pending
    // delivery cannot fill every batch and stop pruning behind them.
    const candidates = await tx
      .select({ id: organizationWebhookEvent.id })
      .from(organizationWebhookEvent)
      .where(
        and(
          lt(organizationWebhookEvent.createdAt, cutoff),
          notExists(pendingInWindow(organizationWebhookEvent.id))
        )
      )
      .orderBy(asc(organizationWebhookEvent.createdAt))
      .limit(PRUNE_BATCH_SIZE)
      .for('update', { skipLocked: true })
    if (candidates.length === 0) return 0
    const candidateIds = candidates.map(({ id }) => id)
    const inUse = await tx
      .selectDistinct({ id: organizationWebhookDelivery.eventId })
      .from(organizationWebhookDelivery)
      .where(
        and(
          inArray(organizationWebhookDelivery.eventId, candidateIds),
          eq(organizationWebhookDelivery.status, 'pending'),
          gt(organizationWebhookDelivery.expiresAt, now)
        )
      )
    const deleted = await tx.delete(organizationWebhookEvent).where(
      and(
        inArray(organizationWebhookEvent.id, candidateIds),
        inUse.length
          ? notInArray(
              organizationWebhookEvent.id,
              inUse.map(({ id }) => id)
            )
          : undefined
      )
    )
    return deleted.count
  })
  if (pruned > 0) logger.info('Pruned organization webhook events', { pruned })
  return pruned
}
