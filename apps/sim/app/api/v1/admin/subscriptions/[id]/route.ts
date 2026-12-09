/**
 * GET /api/v1/admin/subscriptions/[id]
 *
 * Get subscription details.
 *
 * Response: AdminSingleResponse<AdminSubscription>
 *
 * DELETE /api/v1/admin/subscriptions/[id]
 *
 * Cancel a subscription by triggering Stripe cancellation.
 * The Stripe webhook handles all cleanup (same as platform cancellation):
 *   - Updates subscription status to canceled
 *   - Bills final period overages
 *   - Resets usage
 *   - Restores member Pro subscriptions (for team/enterprise)
 *   - Deletes organization (for team/enterprise)
 *   - Syncs usage limits to free tier
 *
 * Query Parameters:
 *   - atPeriodEnd?: boolean - Schedule cancellation at period end instead of immediate (default: false)
 *   - reason?: string - Reason for cancellation (for audit logging)
 *
 * Response: { success: true, message: string, subscriptionId: string, atPeriodEnd: boolean }
 */

import { db } from '@sim/db'
import { subscription } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import {
  adminV1CancelSubscriptionContract,
  adminV1GetSubscriptionContract,
} from '@/lib/api/contracts/v1/admin'
import { parseRequest } from '@/lib/api/server'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import { isSponsoredSubscription } from '@/lib/billing/subscriptions/utils'
import { enqueueCancelAtPeriodEndSync } from '@/lib/billing/webhooks/subscription-sync'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { withAdminAuthParams } from '@/app/api/v1/admin/middleware'
import {
  adminBadRequestResponse,
  adminInternalErrorResponse,
  adminNotFoundResponse,
  adminValidationErrorResponse,
  singleResponse,
} from '@/app/api/v1/admin/responses'
import { toAdminSubscription } from '@/app/api/v1/admin/types'

const logger = createLogger('AdminSubscriptionDetailAPI')

interface RouteParams {
  id: string
}

export const GET = withRouteHandler(
  withAdminAuthParams<RouteParams>(async (request, context) => {
    const parsed = await parseRequest(adminV1GetSubscriptionContract, request, context, {
      validationErrorResponse: adminValidationErrorResponse,
    })
    if (!parsed.success) return parsed.response

    const { id: subscriptionId } = parsed.data.params

    try {
      const [subData] = await db
        .select()
        .from(subscription)
        .where(eq(subscription.id, subscriptionId))
        .limit(1)

      if (!subData) {
        return adminNotFoundResponse('Subscription')
      }

      logger.info(`Admin API: Retrieved subscription ${subscriptionId}`)

      return singleResponse(toAdminSubscription(subData))
    } catch (error) {
      logger.error('Admin API: Failed to get subscription', { error, subscriptionId })
      return adminInternalErrorResponse('Failed to get subscription')
    }
  })
)

export const DELETE = withRouteHandler(
  withAdminAuthParams<RouteParams>(async (request, context) => {
    const parsed = await parseRequest(adminV1CancelSubscriptionContract, request, context, {
      validationErrorResponse: adminValidationErrorResponse,
    })
    if (!parsed.success) return parsed.response

    const { id: subscriptionId } = parsed.data.params
    const { atPeriodEnd, reason: rawReason } = parsed.data.query
    const reason = rawReason || 'Admin cancellation (no reason provided)'

    try {
      const [existing] = await db
        .select()
        .from(subscription)
        .where(eq(subscription.id, subscriptionId))
        .limit(1)

      if (!existing) {
        return adminNotFoundResponse('Subscription')
      }

      if (existing.status === 'canceled') {
        return adminBadRequestResponse('Subscription is already canceled')
      }

      if (!existing.stripeSubscriptionId) {
        return adminBadRequestResponse('Subscription has no Stripe subscription ID')
      }

      if (atPeriodEnd && isSponsoredSubscription(existing)) {
        return adminBadRequestResponse(
          'This subscription is sponsored. Move its end date with the sponsorship extend action, or end it now.'
        )
      }

      if (atPeriodEnd) {
        const stripeSubscriptionId = existing.stripeSubscriptionId
        await db.transaction(async (tx) => {
          await tx
            .update(subscription)
            .set({ cancelAtPeriodEnd: true })
            .where(eq(subscription.id, subscriptionId))

          await enqueueCancelAtPeriodEndSync(tx, {
            stripeSubscriptionId,
            subscriptionId: existing.id,
            cancelAtPeriodEnd: true,
            reason: reason ?? 'admin-cancel-at-period-end',
          })
        })

        logger.info(
          'Admin API: Scheduled subscription cancellation at period end (DB committed, Stripe queued)',
          {
            subscriptionId,
            stripeSubscriptionId: existing.stripeSubscriptionId,
            plan: existing.plan,
            referenceId: existing.referenceId,
            periodEnd: existing.periodEnd,
            reason,
          }
        )

        return singleResponse({
          success: true,
          message: 'Subscription scheduled to cancel at period end.',
          subscriptionId,
          stripeSubscriptionId: existing.stripeSubscriptionId,
          atPeriodEnd: true,
          periodEnd: existing.periodEnd?.toISOString() ?? null,
        })
      }

      // Immediate cancellation — stays synchronous. Stripe's
      // `customer.subscription.deleted` webhook triggers full cleanup
      // (overage bill, usage reset, Pro restore, org delete) via
      // `handleSubscriptionDeleted`, so no outbox needed here.
      const stripe = requireStripeClient()
      await stripe.subscriptions.cancel(
        existing.stripeSubscriptionId,
        { prorate: true, invoice_now: true },
        { idempotencyKey: `admin-cancel:${existing.stripeSubscriptionId}` }
      )

      logger.info('Admin API: Triggered immediate subscription cancellation on Stripe', {
        subscriptionId,
        stripeSubscriptionId: existing.stripeSubscriptionId,
        plan: existing.plan,
        referenceId: existing.referenceId,
        reason,
      })

      return singleResponse({
        success: true,
        message: 'Subscription cancellation triggered. Webhook will complete cleanup.',
        subscriptionId,
        stripeSubscriptionId: existing.stripeSubscriptionId,
        atPeriodEnd: false,
      })
    } catch (error) {
      logger.error('Admin API: Failed to cancel subscription', { error, subscriptionId })
      return adminInternalErrorResponse('Failed to cancel subscription')
    }
  })
)
