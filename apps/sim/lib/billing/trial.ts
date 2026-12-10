import { db } from '@sim/db'
import { subscription, trialCard, userStats } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { toRecord } from '@sim/utils/object'
import { and, asc, eq, isNotNull, notInArray, or, sql } from 'drizzle-orm'
import Stripe from 'stripe'
import { PRO_CREDIT_TIER, PRO_TRIAL_DAYS } from '@/lib/billing/constants'
import { syncUsageLimitsFromSubscription } from '@/lib/billing/core/usage'
import { buildPlanName, isPro } from '@/lib/billing/plan-helpers'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import { stripeWebhookIdempotency } from '@/lib/billing/webhooks/idempotency'
import { acquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import type { DbClient } from '@/lib/db/types'

const logger = createLogger('ProTrial')

/** Statuses a checkout leaves behind without ever trialing or paying: abandoned or failed. */
const NEVER_STARTED_STATUSES = ['incomplete', 'incomplete_expired']

/** The only plan a checkout trial is offered on: personal Pro. */
const TRIAL_PLAN = buildPlanName('pro', PRO_CREDIT_TIER.credits)

/** The refusal that cancels a trial instead of charging for it. */
const PREPAID_REFUSAL = 'card-prepaid'

/** The refusal the card check marks a subscription with, read from its stored metadata. */
const TRIAL_REFUSAL = sql`(${subscription.metadata}->>'trialRefusal')`

type TrialCheckoutParams = Pick<
  Stripe.Checkout.SessionCreateParams,
  'payment_method_types' | 'payment_method_collection' | 'subscription_data'
>

/**
 * Whether an account may start a Pro free trial: it has never trialed or held a subscription and
 * still holds its free allowance (an account reusing a deleted one's identity does not). Abandoned
 * checkouts and trials canceled for a prepaid card do not count. The card check runs later, at
 * checkout ({@link enforceTrialCardEligibility}).
 */
export async function isProTrialEligible(
  userId: string,
  executor: DbClient = db
): Promise<boolean> {
  const [[stats], [earlierSubscription]] = await Promise.all([
    executor
      .select({ freeTierEligible: userStats.freeTierEligible })
      .from(userStats)
      .where(eq(userStats.userId, userId))
      .limit(1),
    executor
      .select({ id: subscription.id })
      .from(subscription)
      .where(
        and(
          eq(subscription.referenceId, userId),
          or(
            isNotNull(subscription.trialStart),
            notInArray(subscription.status, NEVER_STARTED_STATUSES)
          ),
          sql`${TRIAL_REFUSAL} is distinct from ${PREPAID_REFUSAL}`
        )
      )
      .limit(1),
  ])
  return Boolean(stats?.freeTierEligible) && !earlierSubscription
}

/** Whether an account has had a Pro trial canceled for a prepaid card. */
export async function hasPrepaidTrialRefusal(
  userId: string,
  executor: DbClient = db
): Promise<boolean> {
  const [refused] = await executor
    .select({ id: subscription.id })
    .from(subscription)
    .where(and(eq(subscription.referenceId, userId), sql`${TRIAL_REFUSAL} = ${PREPAID_REFUSAL}`))
    .limit(1)
  return Boolean(refused)
}

/**
 * The Checkout parameters that start a new subscriber's Pro free trial, or none when the checkout
 * does not qualify. Only a personal checkout of the Pro tier qualifies, for an account
 * {@link isProTrialEligible} admits. The card is collected up front and must be a card, so
 * {@link enforceTrialCardEligibility} can check it; a trial left without a payment method cancels
 * instead of invoicing.
 *
 * `skipTrial` turns the checkout into a plain paid one, but only for an account
 * {@link hasPrepaidTrialRefusal} reports, since a prepaid card's trial always cancels.
 */
export async function getProTrialCheckoutParams(params: {
  userId: string
  referenceId: string
  planName: string
  skipTrial?: boolean
}): Promise<TrialCheckoutParams | null> {
  if (params.referenceId !== params.userId) return null
  if (params.planName !== TRIAL_PLAN) return null
  if (!(await isProTrialEligible(params.userId))) return null
  if (params.skipTrial && (await hasPrepaidTrialRefusal(params.userId))) return null

  return {
    payment_method_types: ['card'],
    payment_method_collection: 'always',
    subscription_data: {
      trial_period_days: PRO_TRIAL_DAYS,
      trial_settings: { end_behavior: { missing_payment_method: 'cancel' } },
    },
  }
}

/** Why the trial card check ended a trial and charged the card at once. */
export type TrialRefusal = 'card-unidentified' | 'card-already-trialed' | 'account-already-trialed'

/**
 * What the trial card check decided for a checkout: the trial is `kept`; `refused` and ended at
 * once, so Stripe charges the card for the first period as for any paid checkout; or `canceled`
 * with nothing charged, because the card is prepaid. `not-a-trial` is any subscription other than a
 * running Pro checkout trial, which the check leaves alone.
 */
export type TrialCardVerdict =
  | { status: 'kept' }
  | { status: 'refused'; refusal: TrialRefusal }
  | { status: 'canceled' }
  | { status: 'not-a-trial' }

/**
 * Whether a subscription's stored metadata marks a trial the card check canceled for a prepaid
 * card. Such a subscription never counted as a plan, so its ending sends no plan-ended notice.
 */
export function isCanceledPrepaidTrial(metadata: unknown): boolean {
  return toRecord(metadata).trialRefusal === PREPAID_REFUSAL
}

/**
 * Holds each Pro trial to an eligible card: a credit or debit card that has not started another
 * trial, on an account with no earlier trial. Runs when a checkout completes. A trial whose card is
 * prepaid is canceled with nothing charged, and is marked so it does not count against the
 * account's trial ({@link isProTrialEligible}). A trial whose card already started another trial
 * or cannot be identified, or whose account already has an earlier trial (two checkouts racing),
 * ends at once and is charged. Only a Pro checkout trial is judged; any other trialing subscription
 * is left alone.
 *
 * A card whose funding Stripe reports as `unknown` is allowed: Stripe returns it when the issuer
 * does not say, which covers ordinary cards too, and the one-trial-per-card rule still holds it.
 *
 * Every trial on an eligible card records a claim on it, and the first claim wins: a card's winner
 * is whichever subscription claimed it, and an account's winner is its earliest claim. Claims for
 * one account are made one at a time under a lock and stamped with the clock at that moment, so
 * racing checkouts agree on the order. The verdict reads only the card and the claims, so a
 * redelivered webhook reaches the same verdict, and a check that failed partway is safe to run
 * again.
 *
 * @param subscription - the plan and payer (`referenceId`, the user for a personal plan) Sim
 *   recorded for this checkout
 */
export async function enforceTrialCardEligibility(
  stripeSubscription: Stripe.Subscription,
  subscription: { plan: string; referenceId: string }
): Promise<TrialCardVerdict> {
  if (!stripeSubscription.trial_start || subscription.plan !== TRIAL_PLAN) {
    return { status: 'not-a-trial' }
  }
  const trialing = stripeSubscription.status === 'trialing'

  const stripe = requireStripeClient()
  const userId = subscription.referenceId
  const refusal = await findTrialRefusal(stripe, stripeSubscription, userId)
  if (!refusal) {
    if (!trialing) return { status: 'not-a-trial' }
    await logTrialStarted(stripeSubscription.id, userId)
    return { status: 'kept' }
  }
  if (refusal === PREPAID_REFUSAL) {
    // Past its trial, the plan is only Sim's to cancel if this check already began canceling it;
    // otherwise it was paid for (say, the trial was ended early) and stays.
    if (!trialing && !(await isMarkedPrepaidTrial(stripeSubscription.id))) {
      return { status: 'not-a-trial' }
    }
    await cancelPrepaidTrial(stripe, stripeSubscription, userId)
    return { status: 'canceled' }
  }
  // A retry can find the trial already ended by an earlier run whose response was lost.
  if (!trialing) return { status: 'refused', refusal }

  await stripe.subscriptions.update(
    stripeSubscription.id,
    { trial_end: 'now' },
    { idempotencyKey: `end-ineligible-trial:${stripeSubscription.id}` }
  )
  logger.info('Ended an ineligible trial; the card is charged now', {
    userId,
    stripeSubscriptionId: stripeSubscription.id,
    refusal,
  })
  return { status: 'refused', refusal }
}

async function isMarkedPrepaidTrial(stripeSubscriptionId: string): Promise<boolean> {
  const [row] = await db
    .select({ metadata: subscription.metadata })
    .from(subscription)
    .where(eq(subscription.stripeSubscriptionId, stripeSubscriptionId))
    .limit(1)
  return isCanceledPrepaidTrial(row?.metadata)
}

/**
 * Cancels a prepaid card's trial with no invoice and no proration, so nothing is charged. The local
 * row is marked and closed first, so the plan grants nothing even before Stripe's deletion webhook
 * arrives, and a retry after a partial failure finishes the cancel. Every step is idempotent.
 */
async function cancelPrepaidTrial(
  stripe: Stripe,
  stripeSubscription: Stripe.Subscription,
  userId: string
): Promise<void> {
  await db
    .update(subscription)
    .set({
      status: 'canceled',
      metadata: sql`(coalesce(${subscription.metadata}::jsonb, '{}'::jsonb) || jsonb_build_object('trialRefusal', ${PREPAID_REFUSAL}::text))::json`,
    })
    .where(eq(subscription.stripeSubscriptionId, stripeSubscription.id))
  // Takes back a trial allowance an earlier step may have granted before this check settled.
  await syncUsageLimitsFromSubscription(userId)
  if (stripeSubscription.status !== 'canceled') {
    await stripe.subscriptions.cancel(
      stripeSubscription.id,
      { invoice_now: false, prorate: false },
      { idempotencyKey: `cancel-prepaid-trial:${stripeSubscription.id}` }
    )
  }
  logger.info('Canceled a prepaid card trial; nothing is charged', {
    userId,
    stripeSubscriptionId: stripeSubscription.id,
  })
}

/**
 * Logs `Pro trial started` once per kept trial; production alerting counts the line to catch a
 * spike in trial starts. Activation and the checkout webhook's retry can both keep the same trial,
 * so the line is claimed per subscription, and a failed claim never changes the trial's verdict.
 */
async function logTrialStarted(stripeSubscriptionId: string, userId: string): Promise<void> {
  await stripeWebhookIdempotency
    .executeOrSkipInProgress('pro-trial-started', stripeSubscriptionId, async () => {
      logger.info('Pro trial started', { userId, stripeSubscriptionId })
    })
    .catch((error: unknown) => {
      logger.warn('Could not record a trial start', {
        stripeSubscriptionId,
        error: getErrorMessage(error),
      })
    })
}

/**
 * Enforces {@link enforceTrialCardEligibility} for a completed checkout, from the webhook path that
 * Stripe retries on failure, so a check that failed in the plugin's completion hook still runs.
 * A trial whose subscription Sim has not recorded yet fails, so the retried webhook records it
 * first.
 *
 * @returns the checkout's trial and its verdict, or null when the checkout started no trial
 */
export async function enforceTrialCardEligibilityForCheckout(
  session: Stripe.Checkout.Session
): Promise<{
  subscription: { id: string; plan: string; referenceId: string }
  stripeSubscription: Stripe.Subscription
  verdict: TrialCardVerdict
} | null> {
  if (session.mode !== 'subscription' || !session.subscription) return null
  const stripeSubscriptionId =
    typeof session.subscription === 'string' ? session.subscription : session.subscription.id
  const stripeSubscription =
    await requireStripeClient().subscriptions.retrieve(stripeSubscriptionId)
  if (!stripeSubscription.trial_start) return null

  const [recorded] = await db
    .select({ id: subscription.id, plan: subscription.plan, referenceId: subscription.referenceId })
    .from(subscription)
    .where(eq(subscription.stripeSubscriptionId, stripeSubscriptionId))
    .limit(1)
  if (!recorded) {
    throw new Error(`Trialing subscription ${stripeSubscriptionId} is not recorded yet`)
  }
  const verdict = await enforceTrialCardEligibility(stripeSubscription, recorded)
  return { subscription: recorded, stripeSubscription, verdict }
}

/**
 * Charges a Pro trial's first paid period as soon as the trial runs out. Stripe makes the plan
 * active at once but holds that invoice as a draft for about an hour, which would hand the plan's
 * full allowance to a card that was never charged. A decline moves the plan to past due, and
 * Stripe's `invoice.payment_failed` blocks the payer.
 *
 * Acts only on a draft Stripe would collect itself, so a trial ended early (charged at once) and
 * paused collection are left alone. Never fails the webhook over a Stripe error: Stripe still
 * collects the invoice on its own schedule, while a redelivery would write the event's older
 * subscription state over newer state.
 */
export async function chargeConvertedTrial(event: Stripe.Event): Promise<void> {
  if (
    event.type !== 'customer.subscription.updated' ||
    event.data.previous_attributes?.status !== 'trialing' ||
    event.data.object.status !== 'active'
  ) {
    return
  }

  const stripeSubscriptionId = event.data.object.id
  const [recorded] = await db
    .select({ plan: subscription.plan })
    .from(subscription)
    .where(eq(subscription.stripeSubscriptionId, stripeSubscriptionId))
    .limit(1)
  if (!isPro(recorded?.plan)) return

  const stripe = requireStripeClient()
  try {
    const { latest_invoice: invoice } = await stripe.subscriptions.retrieve(stripeSubscriptionId, {
      expand: ['latest_invoice'],
    })
    if (
      !invoice ||
      typeof invoice === 'string' ||
      !invoice.id ||
      invoice.status !== 'draft' ||
      !invoice.auto_advance ||
      invoice.collection_method !== 'charge_automatically'
    ) {
      return
    }

    const finalized = await stripe.invoices.finalizeInvoice(invoice.id)
    // Finalizing settles an invoice that credit covers in full, which leaves nothing to charge.
    if (finalized.status === 'open') await stripe.invoices.pay(invoice.id)
  } catch (error) {
    if (error instanceof Stripe.errors.StripeCardError) {
      logger.info("A converted trial's first charge was declined", {
        stripeSubscriptionId,
        code: error.code,
      })
      return
    }
    logger.error('Could not charge a converted trial at once; Stripe collects it later', {
      stripeSubscriptionId,
      error,
    })
  }
}

async function findTrialRefusal(
  stripe: Stripe,
  stripeSubscription: Stripe.Subscription,
  userId: string
): Promise<TrialRefusal | typeof PREPAID_REFUSAL | null> {
  const card = await getCard(stripe, stripeSubscription.default_payment_method)
  if (card?.funding === 'prepaid') return PREPAID_REFUSAL
  const fingerprint = card?.fingerprint
  if (!fingerprint) return 'card-unidentified'

  const claims = await db.transaction(async (tx) => {
    await acquireAdvisoryXactLock(tx, 'trial_card_claim', `trial-card:${userId}`)
    await tx
      .insert(trialCard)
      .values({
        fingerprint,
        userId,
        stripeSubscriptionId: stripeSubscription.id,
        createdAt: sql`clock_timestamp()`,
      })
      .onConflictDoNothing({ target: trialCard.fingerprint })
    return tx
      .select({
        fingerprint: trialCard.fingerprint,
        userId: trialCard.userId,
        stripeSubscriptionId: trialCard.stripeSubscriptionId,
      })
      .from(trialCard)
      .where(or(eq(trialCard.fingerprint, fingerprint), eq(trialCard.userId, userId)))
      .orderBy(asc(trialCard.createdAt), asc(trialCard.stripeSubscriptionId))
  })

  const cardWinner = claims.find((claim) => claim.fingerprint === fingerprint)
  if (cardWinner?.stripeSubscriptionId !== stripeSubscription.id) return 'card-already-trialed'
  const accountWinner = claims.find((claim) => claim.userId === userId)
  if (accountWinner?.stripeSubscriptionId !== stripeSubscription.id) {
    return 'account-already-trialed'
  }
  return null
}

async function getCard(
  stripe: Stripe,
  paymentMethod: string | Stripe.PaymentMethod | null
): Promise<Stripe.PaymentMethod.Card | null> {
  if (!paymentMethod) return null
  const resolved =
    typeof paymentMethod === 'string'
      ? await stripe.paymentMethods.retrieve(paymentMethod)
      : paymentMethod
  return resolved.card ?? null
}
