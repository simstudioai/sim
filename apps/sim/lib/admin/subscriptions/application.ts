import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { subscription } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, count, eq, type SQL } from 'drizzle-orm'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { type AdminPageInput, adminPagination } from '@/lib/admin/pagination'
import { adminSubscriptionOperations } from '@/lib/admin/subscriptions/operations'
import { toAdminSubscription } from '@/lib/admin/subscriptions/views'
import { isSubscriptionOrgScoped } from '@/lib/billing/core/billing'
import { getAdminCancellableSubscription } from '@/lib/billing/core/billing-policy'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import { enqueueCancelAtPeriodEndSync } from '@/lib/billing/webhooks/subscription-sync'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const logger = createLogger('AdminSubscriptions')

interface ListSubscriptionsInput extends AdminPageInput {
  plan?: string
  status?: string
}

export const listAdminSubscriptions = defineAdminUseCase(
  adminSubscriptionOperations.list,
  async ({ input }: AdminUseCaseArgs<ListSubscriptionsInput>) => {
    const { limit, offset } = input
    const conditions: SQL<unknown>[] = []
    if (input.plan) conditions.push(eq(subscription.plan, input.plan))
    if (input.status) conditions.push(eq(subscription.status, input.status))
    const where = conditions.length > 0 ? and(...conditions) : undefined

    const [[{ total }], rows] = await Promise.all([
      db.select({ total: count() }).from(subscription).where(where),
      db
        .select()
        .from(subscription)
        .where(where)
        .orderBy(subscription.plan)
        .limit(limit)
        .offset(offset),
    ])
    return {
      data: rows.map(toAdminSubscription),
      pagination: adminPagination(total, limit, offset),
    }
  }
)

export const getAdminSubscription = defineAdminUseCase(
  adminSubscriptionOperations.get,
  async ({ input }: AdminUseCaseArgs<{ id: string }>) => {
    const [row] = await db.select().from(subscription).where(eq(subscription.id, input.id)).limit(1)
    if (!row) throw new OrchestrationError('not_found', 'Subscription not found')
    return { data: toAdminSubscription(row) }
  }
)

interface CancelSubscriptionInput {
  subscriptionId: string
  atPeriodEnd: boolean
  reason?: string
}

/**
 * Cancels at period end by committing the flag and queueing the Stripe sync together, or
 * immediately on Stripe, whose `customer.subscription.deleted` webhook runs the full cleanup.
 */
export const cancelAdminSubscription = defineAdminUseCase(
  adminSubscriptionOperations.cancel,
  async ({ input, audit }: AdminUseCaseArgs<CancelSubscriptionInput>) => {
    const { subscriptionId, atPeriodEnd } = input
    const reason = input.reason || 'Admin cancellation (no reason provided)'

    let existing: Awaited<ReturnType<typeof getAdminCancellableSubscription>>
    try {
      existing = await getAdminCancellableSubscription(db, subscriptionId, atPeriodEnd)
    } catch (error) {
      if (!(error instanceof OrchestrationError)) throw error
      throw error.code === 'not_found'
        ? new OrchestrationError('not_found', 'Subscription not found')
        : new OrchestrationError('validation', error.message)
    }

    const organizationId = (await isSubscriptionOrgScoped(existing)) ? existing.referenceId : null
    const recordRequest = (timing: 'period_end' | 'immediate') =>
      audit({
        action: AuditAction.SUBSCRIPTION_CANCELLED,
        resourceType: AuditResourceType.SUBSCRIPTION,
        resourceId: existing.id,
        description: `Admin requested ${timing === 'period_end' ? 'period-end' : 'immediate'} subscription cancellation`,
        metadata: {
          ...(organizationId ? { organizationId } : { targetUserId: existing.referenceId }),
          plan: existing.plan,
          timing,
          reason: input.reason ?? null,
        },
      })

    if (atPeriodEnd) {
      await db.transaction(async (tx) => {
        await tx
          .update(subscription)
          .set({ cancelAtPeriodEnd: true })
          .where(eq(subscription.id, subscriptionId))
        await enqueueCancelAtPeriodEndSync(tx, {
          stripeSubscriptionId: existing.stripeSubscriptionId,
          subscriptionId: existing.id,
          cancelAtPeriodEnd: true,
          reason,
        })
      })

      recordRequest('period_end')
      logger.info('Scheduled subscription cancellation at period end', {
        subscriptionId,
        stripeSubscriptionId: existing.stripeSubscriptionId,
        plan: existing.plan,
        referenceId: existing.referenceId,
        periodEnd: existing.periodEnd,
        reason,
      })

      return {
        data: {
          success: true as const,
          message: 'Subscription scheduled to cancel at period end.',
          subscriptionId,
          stripeSubscriptionId: existing.stripeSubscriptionId,
          atPeriodEnd: true,
          periodEnd: existing.periodEnd?.toISOString() ?? null,
        },
      }
    }

    const stripe = requireStripeClient()
    await stripe.subscriptions.cancel(
      existing.stripeSubscriptionId,
      { prorate: true, invoice_now: true },
      { idempotencyKey: `admin-cancel:${existing.stripeSubscriptionId}` }
    )

    recordRequest('immediate')
    logger.info('Triggered immediate subscription cancellation on Stripe', {
      subscriptionId,
      stripeSubscriptionId: existing.stripeSubscriptionId,
      plan: existing.plan,
      referenceId: existing.referenceId,
      reason,
    })

    return {
      data: {
        success: true as const,
        message: 'Subscription cancellation triggered. Webhook will complete cleanup.',
        subscriptionId,
        stripeSubscriptionId: existing.stripeSubscriptionId,
        atPeriodEnd: false,
      },
    }
  }
)
