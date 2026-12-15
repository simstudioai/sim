import { db } from '@sim/db'
import { organizationWebhookDelivery, organizationWebhookEvent } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, asc, eq, gt, inArray, lt, notInArray, sql } from 'drizzle-orm'
import { scheduleNextProbeTx } from '@/lib/organization-webhooks/schedule'

const logger = createLogger('OrganizationWebhookRetention')

/** How long events and their deliveries stay readable and redeliverable. */
const ORGANIZATION_WEBHOOK_RETENTION_MS = 30 * 24 * 60 * 60_000
/** Most events deleted, and most stuck deliveries settled, per maintenance run. */
const PRUNE_BATCH_SIZE = 1_000

/**
 * Settles deliveries still `pending` past their 24-hour window. The delivery handler does this
 * itself when it runs, but a delivery whose outbox row dead-lettered would otherwise stay pending
 * for good, and keep its event from ever being pruned. If it was its endpoint's probe, the next
 * oldest pending delivery takes over within a minute.
 */
async function failExpiredDeliveries(now: Date): Promise<number> {
  const expired = db
    .select({ id: organizationWebhookDelivery.id })
    .from(organizationWebhookDelivery)
    .where(
      and(
        eq(organizationWebhookDelivery.status, 'pending'),
        lt(organizationWebhookDelivery.expiresAt, now)
      )
    )
    .limit(PRUNE_BATCH_SIZE)
  const failed = await db
    .update(organizationWebhookDelivery)
    .set({ status: 'failed', nextAttemptAt: null, completedAt: now })
    .where(
      and(
        inArray(organizationWebhookDelivery.id, expired),
        eq(organizationWebhookDelivery.status, 'pending')
      )
    )
    .returning({ endpointId: organizationWebhookDelivery.endpointId })
  for (const endpointId of new Set(failed.map((row) => row.endpointId))) {
    await db.transaction((tx) => scheduleNextProbeTx(tx, endpointId, now))
  }
  return failed.length
}

/**
 * Deletes one oldest-first batch of events older than the retention window, with their
 * deliveries. An event with a delivery still pending inside its window, such as a recent
 * redelivery, is kept until that delivery settles. The candidates are locked first and only then
 * checked for pending deliveries, in a later statement that sees every redelivery committed before
 * the lock; one inserted after it waits on the lock and then finds its event gone. Overlapping
 * runs skip each other's locked rows.
 */
export async function pruneOrganizationWebhookHistory(now = new Date()): Promise<number> {
  const settled = await failExpiredDeliveries(now)
  if (settled > 0) logger.info('Failed expired organization webhook deliveries', { settled })

  const cutoff = new Date(now.getTime() - ORGANIZATION_WEBHOOK_RETENTION_MS)
  const pruned = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('statement_timeout', '10000', true)`)
    const candidates = await tx
      .select({ id: organizationWebhookEvent.id })
      .from(organizationWebhookEvent)
      .where(lt(organizationWebhookEvent.createdAt, cutoff))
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
