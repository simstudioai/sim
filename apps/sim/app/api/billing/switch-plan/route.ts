import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { createLogger } from '@sim/logger'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { APIError } from 'better-auth/api'
import { type NextRequest, NextResponse } from 'next/server'
import { billingSwitchPlanContract } from '@/lib/api/contracts/subscription'
import { parseRequest } from '@/lib/api/server'
import { getSession } from '@/lib/auth'
import { TRIAL_PLAN_CHANGE_MESSAGE } from '@/lib/billing/authorization'
import {
  type CheckoutAdmissionClaim,
  claimCheckoutAdmission,
  releaseCheckoutAdmission,
} from '@/lib/billing/checkout-admission'
import { getEffectiveBillingStatus } from '@/lib/billing/core/access'
import { getOrganizationSubscription, isSubscriptionOrgScoped } from '@/lib/billing/core/billing'
import { isOrganizationOwnerOrAdmin } from '@/lib/billing/core/organization'
import {
  getHighestPriorityPersonalSubscription,
  getHighestPrioritySubscription,
} from '@/lib/billing/core/plan'
import { readSwitchBasis, recordPlanSwitch } from '@/lib/billing/core/plan-switch'
import { getPlanTierCredits, getPlanType, isEnterprise, isPro } from '@/lib/billing/plan-helpers'
import { getPlanByName } from '@/lib/billing/plans'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import { billingPolicy } from '@/lib/billing/subscriptions/policy'
import {
  hasUsableSubscriptionAccess,
  hasUsableSubscriptionStatus,
  isOrgScopedSubscription,
  isTrialingSubscription,
} from '@/lib/billing/subscriptions/utils'
import { canManageWorkspaceBilling } from '@/lib/billing/workspace-permissions'
import { isBillingEnabled } from '@/lib/core/config/env-flags'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { captureServerEvent } from '@/lib/posthog/server'
import { getWorkspaceHostContextForViewer } from '@/lib/workspaces/host-context'

const logger = createLogger('SwitchPlan')

/**
 * POST /api/billing/switch-plan
 *
 * Switches a subscription's tier and/or billing interval via direct Stripe API.
 * Covers: Pro <-> Max, monthly <-> annual, and team tier changes.
 * Uses proration -- no Billing Portal redirect.
 *
 * Body:
 *   targetPlanName: string  -- e.g. 'pro_6000', 'team_25000'
 *   interval?: 'month' | 'year'  -- if omitted, keeps the current interval
 */
export const POST = withRouteHandler(async (request: NextRequest) => {
  const session = await getSession()
  let admission: CheckoutAdmissionClaim | null = null

  try {
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    if (!isBillingEnabled) {
      return NextResponse.json({ error: 'Billing is not enabled' }, { status: 400 })
    }

    const parsed = await parseRequest(billingSwitchPlanContract, request, {})
    if (!parsed.success) return parsed.response

    const { targetPlanName, interval, workspaceId } = parsed.data.body
    const userId = session.user.id

    const hostContext = workspaceId
      ? await getWorkspaceHostContextForViewer(workspaceId, userId)
      : null
    if (workspaceId && (!hostContext || !canManageWorkspaceBilling(hostContext, userId))) {
      return NextResponse.json(
        { error: 'Only workspace billing administrators can change this plan' },
        { status: 403 }
      )
    }

    // Each lookup carries the row's sponsorship record. A sponsorship still being issued has no
    // entitled row yet, so it is refused below as having no active subscription.
    const sub = hostContext
      ? hostContext.hostOrganizationId
        ? await getOrganizationSubscription(hostContext.hostOrganizationId)
        : await getHighestPriorityPersonalSubscription(hostContext.workspace.billedAccountUserId)
      : await getHighestPrioritySubscription(userId)
    if (!sub || !sub.stripeSubscriptionId) {
      return NextResponse.json({ error: 'No active subscription found' }, { status: 404 })
    }

    const { billingBlocked, billingBlockedReason } = hostContext
      ? hostContext.ownerBilling
      : await getEffectiveBillingStatus(userId)
    if (!hasUsableSubscriptionAccess(sub.status, billingBlocked)) {
      return NextResponse.json(
        {
          error:
            billingBlockedReason === 'dispute'
              ? 'Plan changes are paused while a payment dispute is open. Contact support to resolve it.'
              : 'Your last payment failed. Update your payment method under Settings > Billing, then change your plan.',
        },
        { status: 400 }
      )
    }

    // The plan, interval and allowance of a sponsorship are fixed by the admin who issued it, and
    // an Enterprise contract's by its terms.
    const policy = billingPolicy(sub, sub.sponsorship)
    if (!policy.changes.switchPlan) {
      return NextResponse.json(
        {
          error: policy.sponsorship
            ? 'Sponsored plan changes must be handled via support'
            : 'Enterprise plan changes must be handled via support',
        },
        { status: 400 }
      )
    }

    if (isEnterprise(targetPlanName)) {
      return NextResponse.json(
        { error: 'Enterprise plan changes must be handled via support' },
        { status: 400 }
      )
    }

    // A Pro trial's fixed allowance is counted per billing period, and a price change restarts the
    // period, so a switch during the trial would start the cap over. Pro is only ever personal.
    const isProPlan = isPro(sub.plan)
    if (isProPlan && isTrialingSubscription(sub)) {
      return NextResponse.json({ error: TRIAL_PLAN_CHANGE_MESSAGE }, { status: 409 })
    }

    const targetPlan = getPlanByName(targetPlanName)
    if (!targetPlan) {
      return NextResponse.json({ error: 'Target plan not found' }, { status: 400 })
    }

    const currentPlanType = getPlanType(sub.plan)
    const targetPlanType = getPlanType(targetPlanName)
    if (currentPlanType !== targetPlanType) {
      return NextResponse.json(
        { error: 'Cannot switch between individual and team plans via this endpoint' },
        { status: 400 }
      )
    }

    if (isOrgScopedSubscription(sub, userId)) {
      const hasPermission = await isOrganizationOwnerOrAdmin(userId, sub.referenceId)
      if (!hasPermission) {
        return NextResponse.json({ error: 'Only team admins can change the plan' }, { status: 403 })
      }
    }

    // One plan change or checkout per billing reference at a time, each computed from the plan
    // as it stands once admitted: a second switch must not snapshot the first one's new allowance.
    try {
      admission = await claimCheckoutAdmission(sub.referenceId)
    } catch (error) {
      if (!(error instanceof APIError)) throw error
      return NextResponse.json(
        { error: 'A plan change is already in progress. Please wait a moment and try again.' },
        { status: 409 }
      )
    }
    const orgScoped = await isSubscriptionOrgScoped(sub)
    const basis = await readSwitchBasis(sub, {
      type: orgScoped ? 'organization' : 'user',
      id: sub.referenceId,
    })
    if (!basis) {
      return NextResponse.json(
        { error: 'Your plan just changed. Refresh the page and try again.' },
        { status: 409 }
      )
    }

    const stripe = requireStripeClient()
    const stripeSubscription = await stripe.subscriptions.retrieve(sub.stripeSubscriptionId)

    if (!hasUsableSubscriptionStatus(stripeSubscription.status)) {
      return NextResponse.json({ error: 'Stripe subscription is not active' }, { status: 400 })
    }
    // The row can trail Stripe: a trial whose start webhook has not landed is still a trial.
    if (isProPlan && isTrialingSubscription(stripeSubscription)) {
      return NextResponse.json({ error: TRIAL_PLAN_CHANGE_MESSAGE }, { status: 409 })
    }

    const subscriptionItem = stripeSubscription.items.data[0]
    if (!subscriptionItem) {
      return NextResponse.json({ error: 'No subscription item found in Stripe' }, { status: 500 })
    }

    const currentInterval = subscriptionItem.price?.recurring?.interval
    const targetInterval = interval ?? currentInterval ?? 'month'

    // An annual term's usage was covered by its tier's allowance; a lower tier mid-term would
    // re-price that usage as overage, so the downgrade waits for renewal.
    if (
      currentInterval === 'year' &&
      getPlanTierCredits(targetPlanName) < getPlanTierCredits(sub.plan)
    ) {
      return NextResponse.json(
        {
          error:
            'A lower tier is not available partway through an annual term. You can switch when your plan renews.',
        },
        { status: 400 }
      )
    }

    const targetPriceId =
      targetInterval === 'year' ? targetPlan.annualDiscountPriceId : targetPlan.priceId

    if (!targetPriceId) {
      return NextResponse.json(
        { error: `No ${targetInterval} price configured for plan ${targetPlanName}` },
        { status: 400 }
      )
    }

    const alreadyOnStripePrice = subscriptionItem.price?.id === targetPriceId
    const alreadyInDb = sub.plan === targetPlanName

    if (alreadyOnStripePrice && alreadyInDb) {
      return NextResponse.json({ success: true, message: 'Already on this plan and interval' })
    }

    logger.info('Switching subscription', {
      userId,
      subscriptionId: sub.id,
      stripeSubscriptionId: sub.stripeSubscriptionId,
      fromPlan: sub.plan,
      toPlan: targetPlanName,
      fromInterval: currentInterval,
      toInterval: targetInterval,
      targetPriceId,
    })

    // The pool was read before the Stripe update, since its webhook can move the live limit first.
    // A retry finds Stripe already switched, so that read is not from before the switch.
    const previous = alreadyOnStripePrice ? undefined : basis.pool
    // The item's period after the switch: Stripe's response, or the retrieved item on a retry
    // that finds Stripe already on the target price.
    let switchedItem: typeof subscriptionItem | undefined = subscriptionItem
    if (!alreadyOnStripePrice) {
      const currentQuantity = subscriptionItem.quantity ?? 1

      const updated = await stripe.subscriptions.update(sub.stripeSubscriptionId, {
        items: [
          {
            id: subscriptionItem.id,
            price: targetPriceId,
            quantity: currentQuantity,
          },
        ],
        proration_behavior: 'always_invoice',
      })
      switchedItem = updated.items.data.find((item) => item.id === subscriptionItem.id)
    }
    const period = switchedItem
      ? {
          start: new Date(switchedItem.current_period_start * 1000),
          end: new Date(switchedItem.current_period_end * 1000),
        }
      : undefined

    await recordPlanSwitch({
      subscription: basis.subscription,
      targetPlanName,
      targetInterval: targetInterval as 'month' | 'year',
      orgScoped,
      period,
      previous,
    })

    logger.info('Subscription switched successfully', {
      userId,
      subscriptionId: sub.id,
      fromPlan: sub.plan,
      toPlan: targetPlanName,
      interval: targetInterval,
    })

    captureServerEvent(
      userId,
      'subscription_changed',
      { from_plan: sub.plan ?? 'unknown', to_plan: targetPlanName, interval: targetInterval },
      { set: { plan: targetPlanName } }
    )

    if (isOrgScopedSubscription(sub, userId)) {
      recordAudit({
        actorId: userId,
        action: AuditAction.ORG_PLAN_CONVERTED,
        resourceType: AuditResourceType.ORGANIZATION,
        resourceId: sub.referenceId,
        description: `Plan converted from ${sub.plan ?? 'unknown'} to ${targetPlanName}`,
        metadata: {
          organizationId: sub.referenceId,
          subscriptionId: sub.id,
          fromPlan: sub.plan,
          toPlan: targetPlanName,
          interval: targetInterval,
        },
        request,
      })
      captureServerEvent(userId, 'plan_converted', {
        organization_id: sub.referenceId,
        from_plan: sub.plan ?? 'unknown',
        to_plan: targetPlanName,
      })
    }

    return NextResponse.json({ success: true, plan: targetPlanName, interval: targetInterval })
  } catch (error) {
    logger.error('Failed to switch subscription', {
      userId: session?.user?.id,
      error: toError(error).message,
    })
    return NextResponse.json(
      { error: getErrorMessage(error, 'Failed to switch plan') },
      { status: 500 }
    )
  } finally {
    if (admission) await releaseCheckoutAdmission(admission)
  }
})
