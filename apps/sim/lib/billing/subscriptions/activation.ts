import type { subscription as subscriptionTable } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import type Stripe from 'stripe'
import {
  sendPlanWelcomeEmail,
  syncSubscriptionPlan,
  writeBillingInterval,
} from '@/lib/billing/core/subscription'
import {
  ensureOrganizationForTeamSubscription,
  syncSubscriptionUsageLimits,
} from '@/lib/billing/organization'
import { pauseProSubscriptionForOrgCoverage } from '@/lib/billing/organizations/membership'
import { isEnterprise, isLegacyPlan, isPro } from '@/lib/billing/plan-helpers'
import { resolvePlanFromStripeSubscription } from '@/lib/billing/plans'
import { enforceTrialCardEligibility, type TrialCardVerdict } from '@/lib/billing/trial'
import { stripeWebhookIdempotency } from '@/lib/billing/webhooks/idempotency'
import { sendTrialNotStartedEmail } from '@/lib/billing/webhooks/plan-notices'
import { handleSubscriptionCreated } from '@/lib/billing/webhooks/subscription'

const logger = createLogger('SubscriptionActivation')

type SubscriptionRow = typeof subscriptionTable.$inferSelect

/** The Stripe subscription webhook, which creates or re-homes a Team organization on its own. */
export const BILLING_WEBHOOK_ACTOR = { type: 'system', name: 'Billing System' } as const

/** Recorded when activation finishes with its checkout email waiting on the card check. */
const CHECKOUT_EMAIL_DEFERRED = 'checkout-email-deferred'

/**
 * A Stripe price that maps to no catalog plan leaves the stored plan in place. That is expected
 * for enterprise (priced per customer) and for a legacy plan still on the price it was sold at;
 * a catalog plan, or a legacy plan moved to a new price, means a price env var is missing or wrong.
 */
export function logUnresolvedStripePlan(
  hook: 'onSubscriptionComplete' | 'onSubscriptionUpdate',
  details: { subscriptionId: string; dbPlan: string | null; priceId: string | undefined },
  priceChanged: boolean
): void {
  if (isEnterprise(details.dbPlan) || (isLegacyPlan(details.dbPlan) && !priceChanged)) {
    logger.info('Off-catalog Stripe price; keeping the stored plan', details, { hook })
    return
  }
  logger.error(
    'Could not resolve plan from Stripe price; keeping the stored plan — check env var configuration',
    details,
    { hook }
  )
}

/**
 * Sim's side of a new subscription becoming live: plan sync, the organization for an org plan,
 * the free-to-paid transition, the billing interval, usage limits and the welcome email.
 *
 * Checkout reaches it from the Stripe plugin's `onSubscriptionComplete`. A subscription Sim creates
 * itself (a sponsorship) never sends `checkout.session.completed`, so its issue operation calls it
 * directly once the local row holds the Stripe fields. Every step is idempotent by subscription or
 * by `idempotencyKey`, including the welcome email, so a retried webhook or operation repeats
 * nothing.
 */
export async function activateSubscription({
  idempotencyKey,
  stripeSubscription,
  subscription,
}: {
  idempotencyKey: string
  stripeSubscription: Stripe.Subscription
  subscription: SubscriptionRow
}): Promise<void> {
  const { priceId, planFromStripe, isAnnual } =
    resolvePlanFromStripeSubscription(stripeSubscription)

  logger.info('Activating subscription', {
    subscriptionId: subscription.id,
    referenceId: subscription.referenceId,
    dbPlan: subscription.plan,
    planFromStripe,
    priceId,
    isAnnual,
    status: subscription.status,
  })

  // The plugin swallows this hook's errors, so a failed check must not skip the rest of
  // it; `onEvent` runs the check again on the retried checkout webhook.
  const trialVerdict = await enforceTrialCardEligibility(stripeSubscription, subscription).catch(
    (error: unknown) => {
      logger.error('Trial card check failed; retrying via onEvent', {
        subscriptionId: subscription.id,
        error: toError(error).message,
      })
      // The welcome email waits for the retry: its text depends on the verdict.
      return null
    }
  )
  // A trial canceled for a prepaid card never becomes a plan: nothing to activate.
  if (trialVerdict?.status === 'canceled') {
    await sendCheckoutEmailOnce(idempotencyKey, subscription, stripeSubscription, trialVerdict)
    return
  }

  if (!planFromStripe) {
    logUnresolvedStripePlan(
      'onSubscriptionComplete',
      { subscriptionId: subscription.id, dbPlan: subscription.plan, priceId },
      false
    )
  }

  const syncedPlan = await syncSubscriptionPlan(
    subscription.id,
    subscription.plan,
    planFromStripe,
    subscription.referenceId
  )

  const subscriptionForOrg = {
    ...subscription,
    plan: syncedPlan ?? subscription.plan,
    enterpriseOperationId: stripeSubscription.metadata?.enterpriseOperationId ?? null,
  }

  let resolvedSubscription: Awaited<ReturnType<typeof ensureOrganizationForTeamSubscription>>
  try {
    resolvedSubscription = await ensureOrganizationForTeamSubscription(
      subscriptionForOrg,
      BILLING_WEBHOOK_ACTOR
    )
  } catch (orgError) {
    logger.error('Failed to ensure organization for team subscription', {
      subscriptionId: subscription.id,
      referenceId: subscription.referenceId,
      dbPlan: subscription.plan,
      planFromStripe,
      error: toError(orgError).message,
      stack: orgError instanceof Error ? orgError.stack : undefined,
    })
    throw orgError
  }

  /**
   * Transactional fence behind the personal-checkout admission
   * guard: if the user joined a paid organization while their
   * checkout was in flight, pause the fresh personal Pro at
   * period end (same state a paid-org joiner's personal Pro
   * enters; restored automatically if they leave the org).
   *
   * Runs BEFORE the free→paid transition handling: a personal
   * subscription born covered is not a free→paid transition —
   * the org plan keeps governing the user — so the usage reset
   * (which would wipe org-attributed current-period usage) and
   * its instrumentation must not run. Gated on `covered`, not
   * `paused`, so event retries decide identically even when the
   * join path already paused the subscription.
   */
  const coveredByOrganization = isPro(resolvedSubscription.plan)
    ? (await pauseProSubscriptionForOrgCoverage(resolvedSubscription.referenceId)).covered
    : false

  if (!coveredByOrganization) {
    const { status } = resolvedSubscription
    // Stripe always reports a status by the time a subscription completes.
    if (!status) throw new Error('Subscription has no status at activation')
    await handleSubscriptionCreated({ ...resolvedSubscription, status }, idempotencyKey)
  }

  const billingInterval = isAnnual ? 'year' : 'month'
  // The interval decides the included usage, so it is written before the limit sync.
  await writeBillingInterval(resolvedSubscription.id, billingInterval)

  await syncSubscriptionUsageLimits({ ...resolvedSubscription, billingInterval })

  if (trialVerdict) {
    await sendCheckoutEmailOnce(
      idempotencyKey,
      resolvedSubscription,
      stripeSubscription,
      trialVerdict
    )
  } else {
    // Activation is done but its email waits on the card check: the retried checkout webhook
    // sends it once the check settles ({@link sendCheckoutEmailAfterRetry}).
    await stripeWebhookIdempotency.executeWithIdempotency(
      CHECKOUT_EMAIL_DEFERRED,
      idempotencyKey,
      async () => true
    )
  }
}

/**
 * The retried checkout webhook's half of {@link sendCheckoutEmailOnce}: it sends the email only
 * when activation finished but left it waiting on an unsettled card check, so a failed activation
 * never announces a plan. A trial canceled for a prepaid card skips activation, so its notice never
 * waits on it.
 */
export async function sendCheckoutEmailAfterRetry(
  idempotencyKey: string,
  subscription: { id: string; plan: string | null; referenceId: string },
  stripeSubscription: Stripe.Subscription,
  trialVerdict: TrialCardVerdict
): Promise<void> {
  if (trialVerdict.status !== 'canceled') {
    const deferred = await stripeWebhookIdempotency.checkIdempotency(
      CHECKOUT_EMAIL_DEFERRED,
      idempotencyKey
    )
    if (deferred.isFirstTime) return
  }
  await sendCheckoutEmailOnce(idempotencyKey, subscription, stripeSubscription, trialVerdict)
}

/**
 * Sends a new subscription's email once per activation, so the completion hook and the retried
 * checkout webhook (which runs the trial card check again) send it only once between them, and a
 * sponsorship's issue operation can run activation again after a later step fails. A trial canceled
 * for a prepaid card gets a notice that nothing was charged; anything else gets the welcome email,
 * which says whether the trial started or why it was refused.
 */
async function sendCheckoutEmailOnce(
  idempotencyKey: string,
  subscription: { id: string; plan: string | null; referenceId: string },
  stripeSubscription: Stripe.Subscription,
  trialVerdict: TrialCardVerdict
): Promise<void> {
  await stripeWebhookIdempotency.executeWithIdempotency(
    'plan-welcome-email',
    idempotencyKey,
    async () => {
      if (trialVerdict.status === 'canceled') {
        await sendTrialNotStartedEmail(subscription)
        return
      }
      await sendPlanWelcomeEmail(subscription, {
        trialEnd:
          trialVerdict.status === 'kept' && stripeSubscription.trial_end
            ? new Date(stripeSubscription.trial_end * 1000)
            : null,
        trialRefusal: trialVerdict.status === 'refused' ? trialVerdict.refusal : undefined,
      })
    }
  )
}
