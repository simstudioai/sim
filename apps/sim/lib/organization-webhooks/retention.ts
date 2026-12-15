import { db } from '@sim/db'
import { organizationWebhookDelivery, organizationWebhookEvent } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, asc, eq, inArray, lt, notExists, sql } from 'drizzle-orm'

const logger = createLogger('OrganizationWebhookRetention')

/** How long events and their deliveries stay readable and redeliverable. */
const ORGANIZATION_WEBHOOK_RETENTION_MS = 30 * 24 * 60 * 60_000
/** Most events deleted per maintenance run; a larger backlog drains over later runs. */
const PRUNE_BATCH_SIZE = 1_000

/**
 * Deletes one oldest-first batch of events older than the retention window, with their
 * deliveries. An event with a pending delivery, such as a recent redelivery, is kept until that
 * delivery settles. Overlapping runs skip each other's locked rows.
 */
export async function pruneOrganizationWebhookHistory(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - ORGANIZATION_WEBHOOK_RETENTION_MS)
  const pruned = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('statement_timeout', '10000', true)`)
    const expired = await tx
      .select({ id: organizationWebhookEvent.id })
      .from(organizationWebhookEvent)
      .where(
        and(
          lt(organizationWebhookEvent.createdAt, cutoff),
          notExists(
            tx
              .select({ id: organizationWebhookDelivery.id })
              .from(organizationWebhookDelivery)
              .where(
                and(
                  eq(organizationWebhookDelivery.eventId, organizationWebhookEvent.id),
                  eq(organizationWebhookDelivery.status, 'pending')
                )
              )
          )
        )
      )
      .orderBy(asc(organizationWebhookEvent.createdAt))
      .limit(PRUNE_BATCH_SIZE)
      .for('update', { skipLocked: true })
    if (expired.length === 0) return 0
    const deleted = await tx.delete(organizationWebhookEvent).where(
      inArray(
        organizationWebhookEvent.id,
        expired.map((row) => row.id)
      )
    )
    return deleted.count
  })
  if (pruned > 0) logger.info('Pruned organization webhook events', { pruned })
  return pruned
}
