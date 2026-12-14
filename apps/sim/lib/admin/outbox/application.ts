import { db } from '@sim/db'
import { outboxEvent } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toRecord } from '@sim/utils/object'
import { and, desc, eq, sql } from 'drizzle-orm'
import { resolveBillingSyncDeadLetter } from '@/lib/admin/billing-sync-resolution'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { adminOutboxOperations } from '@/lib/admin/outbox/operations'
import type { ContractQuery } from '@/lib/api/contracts/types'
import type {
  AdminV1ResolveOutboxEventBody,
  adminV1ListOutboxContract,
} from '@/lib/api/contracts/v1/admin'
import { enterpriseMetadataSyncPayloadSchema } from '@/lib/billing/enterprise-outbox'
import {
  ENTERPRISE_METADATA_SYNC_EVENT_TYPE,
  ENTERPRISE_PROVISION_EVENT_TYPE,
} from '@/lib/billing/enterprise-outbox-events'
import {
  isSubscriptionSyncEventType,
  lockSubscriptionForSyncRetry,
  recommitSubscriptionSync,
} from '@/lib/billing/webhooks/subscription-sync'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const logger = createLogger('AdminOutbox')

/** The newest events in one status, with counts per status and event type for a health read. */
export const listAdminOutboxEvents = defineAdminUseCase(
  adminOutboxOperations.list,
  async ({ input }: AdminUseCaseArgs<ContractQuery<typeof adminV1ListOutboxContract>>) => {
    const { status, eventType, limit } = input
    const whereConditions = [eq(outboxEvent.status, status)]
    if (eventType) whereConditions.push(eq(outboxEvent.eventType, eventType))

    const [rows, counts] = await Promise.all([
      db
        .select()
        .from(outboxEvent)
        .where(and(...whereConditions))
        .orderBy(desc(outboxEvent.createdAt))
        .limit(limit),
      db
        .select({
          status: outboxEvent.status,
          eventType: outboxEvent.eventType,
          count: sql<number>`count(*)::int`,
        })
        .from(outboxEvent)
        .groupBy(outboxEvent.status, outboxEvent.eventType),
    ])

    return { success: true as const, filter: { status, eventType, limit }, rows, counts }
  }
)

/**
 * Moves a dead-lettered event back to `pending` with its attempts reset, so the worker retries it.
 * A Stripe subscription sync is re-committed with the subscription's current value, so the retry
 * never revives the value it failed with.
 */
export const requeueAdminOutboxEvent = defineAdminUseCase(
  adminOutboxOperations.requeue,
  async ({ input }: AdminUseCaseArgs<{ id: string }>) => {
    const { id } = input
    const [existing] = await db
      .select({ eventType: outboxEvent.eventType, payload: outboxEvent.payload })
      .from(outboxEvent)
      .where(eq(outboxEvent.id, id))
      .limit(1)
    if (existing?.eventType === ENTERPRISE_PROVISION_EVENT_TYPE) {
      throw new OrchestrationError(
        'validation',
        'Enterprise issuance must be retried through its dedicated admin action'
      )
    }
    const metadataIntent =
      existing?.eventType === ENTERPRISE_METADATA_SYNC_EVENT_TYPE
        ? enterpriseMetadataSyncPayloadSchema.safeParse(existing.payload)
        : null
    if (metadataIntent && !metadataIntent.success) {
      throw new OrchestrationError('validation', 'Enterprise metadata intent payload is invalid')
    }
    const deliveryRevision = metadataIntent?.success
      ? metadataIntent.data.deliveryRevision + 1
      : null
    const subscriptionId = toRecord(existing?.payload).subscriptionId
    const subscriptionSync =
      existing &&
      isSubscriptionSyncEventType(existing.eventType) &&
      typeof subscriptionId === 'string'
        ? { eventType: existing.eventType, subscriptionId }
        : null

    const result = await db.transaction(async (tx) => {
      if (subscriptionSync) {
        await lockSubscriptionForSyncRetry(tx, subscriptionSync.subscriptionId)
      }
      const requeued = await tx
        .update(outboxEvent)
        .set({
          status: 'pending',
          attempts: 0,
          lastError: null,
          availableAt: new Date(),
          lockedAt: null,
          processedAt: null,
          ...(deliveryRevision === null
            ? {}
            : {
                payload: sql`(${outboxEvent.payload}::jsonb || ${JSON.stringify({ deliveryRevision })}::jsonb)::json`,
              }),
        })
        .where(and(eq(outboxEvent.id, id), eq(outboxEvent.status, 'dead_letter')))
        .returning({ id: outboxEvent.id, eventType: outboxEvent.eventType })
      if (subscriptionSync && requeued.length > 0) {
        await recommitSubscriptionSync(
          tx,
          subscriptionSync.eventType,
          subscriptionSync.subscriptionId
        )
      }
      return requeued
    })

    const [requeued] = result
    if (!requeued) {
      throw new OrchestrationError(
        'not_found',
        'Event not found or not in dead_letter status. Only dead-lettered events can be requeued.'
      )
    }

    logger.info('Requeued dead-lettered outbox event', {
      eventId: requeued.id,
      eventType: requeued.eventType,
    })
    return { success: true as const, requeued }
  }
)

/**
 * Closes a dead-lettered billing Stripe event an operator remediated by hand or decided needs
 * nothing (see `resolveBillingSyncDeadLetter`).
 */
export const resolveAdminOutboxEvent = defineAdminUseCase(
  adminOutboxOperations.resolve,
  async ({
    input,
    request,
  }: AdminUseCaseArgs<{ id: string; resolution: AdminV1ResolveOutboxEventBody }>) => {
    const resolved = await resolveBillingSyncDeadLetter(input.id, input.resolution, request)
    if (!resolved) {
      throw new OrchestrationError(
        'not_found',
        'Event not found, not in dead_letter status, or not a billing Stripe event. Only dead-lettered billing Stripe events can be resolved.'
      )
    }
    return { success: true as const, resolved }
  }
)
