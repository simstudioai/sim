import { db } from '@sim/db'
import { subscription, subscriptionSponsorship } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getPostgresErrorCode, toError } from '@sim/utils/errors'
import { APIError } from 'better-auth/api'
import { and, eq, isNotNull } from 'drizzle-orm'
import { getAwsMarketplaceProducts } from '@/lib/billing/aws-marketplace/config'
import { holdsMarketplaceLicense } from '@/lib/billing/aws-marketplace/repository'
import { getOrganizationBillingPolicy } from '@/lib/billing/core/billing-policy'
import { isOrganizationOwnerOrAdmin } from '@/lib/billing/core/organization'
import {
  getOrganizationCoverageForMember,
  hasPaidSubscription,
} from '@/lib/billing/core/subscription'
import {
  assertNoUnresolvedEnterpriseIssuance,
  EnterpriseIssuanceInProgressError,
} from '@/lib/billing/enterprise-outbox'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { isEnterprise, isOrgPlan, isPro } from '@/lib/billing/plan-helpers'
import { resolvePlanFromStripeSubscription } from '@/lib/billing/plans'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import {
  type BillingPolicy,
  billingPolicy,
  type SponsorshipKind,
} from '@/lib/billing/subscriptions/policy'
import { isOrgScopedSubscription } from '@/lib/billing/subscriptions/utils'

const logger = createLogger('BillingAuthorization')

/**
 * Prevent a billing reference from starting a second Stripe Checkout while a
 * previously completed Checkout still has a payment in flight.
 *
 * Better Auth intentionally reuses an unbound `incomplete` placeholder when a
 * customer retries an abandoned Checkout. Once Stripe has bound that row to a
 * subscription, however, reusing it would create another Stripe subscription
 * and make later webhooks race to own the same local row.
 */
async function assertNoBoundIncompleteSubscription(referenceId: string): Promise<void> {
  const [pendingSubscription] = await db
    .select({
      id: subscription.id,
      stripeSubscriptionId: subscription.stripeSubscriptionId,
    })
    .from(subscription)
    .where(
      and(
        eq(subscription.referenceId, referenceId),
        eq(subscription.status, 'incomplete'),
        isNotNull(subscription.stripeSubscriptionId)
      )
    )
    .limit(1)

  if (!pendingSubscription) return

  logger.warn('Blocking checkout - Stripe subscription payment is still pending', {
    referenceId,
    subscriptionId: pendingSubscription.id,
    stripeSubscriptionId: pendingSubscription.stripeSubscriptionId,
  })
  throw new APIError('CONFLICT', {
    message:
      'Your subscription payment is still processing. Wait for it to finish before starting another checkout. If this takes longer than expected, contact support.',
  })
}

/**
 * Refuse a Stripe checkout for a reference AWS Marketplace bills. A listed product must be billed
 * entirely through AWS, and such a customer looks Free to Stripe, so a checkout would start a
 * second, real subscription. The client hides plans too, but only this check holds when its
 * license lookup fails.
 */
async function assertNotBilledThroughMarketplace(referenceId: string): Promise<void> {
  const products = getAwsMarketplaceProducts()
  if (products.size === 0) return
  if (!(await holdsMarketplaceLicense(products, referenceId))) return

  logger.warn('Blocking checkout - reference is billed through AWS Marketplace', { referenceId })
  throw new APIError('CONFLICT', {
    message: 'This subscription is billed through AWS Marketplace. Contact support to change it.',
  })
}

/** A checkout's plan name as the Stripe plugin matches it: trimmed and case-insensitive. */
function normalizeCheckoutPlan(plan: unknown): string | undefined {
  return typeof plan === 'string' ? plan.trim().toLowerCase() : undefined
}

/** The most seats one self-serve checkout may request. */
const MAX_CHECKOUT_SEATS = 1000

/**
 * Refuse what a self-serve checkout may not carry. Enterprise is issued by the Sim team with its
 * own Stripe price and terms, so it is never a checkout plan. Subscription metadata is Sim's own:
 * the Stripe plugin copies a request's `metadata` onto the Stripe subscription, where billing
 * reads plan terms, and Sim's client never sends any. Seats must be a whole number in range.
 */
export function assertSelfServeCheckoutRequest(body: {
  plan?: unknown
  metadata?: unknown
  seats?: unknown
}): void {
  if (isEnterprise(normalizeCheckoutPlan(body.plan))) {
    logger.warn('Blocking checkout - Enterprise is not a self-serve plan')
    throw new APIError('BAD_REQUEST', {
      message: 'Enterprise plans are set up by our team. Contact sales to get started.',
    })
  }
  if (body.metadata !== undefined) {
    logger.warn('Blocking checkout - request carries subscription metadata')
    throw new APIError('BAD_REQUEST', { message: 'Checkout does not accept metadata.' })
  }
  if (
    body.seats !== undefined &&
    !(
      typeof body.seats === 'number' &&
      Number.isInteger(body.seats) &&
      body.seats >= 1 &&
      body.seats <= MAX_CHECKOUT_SEATS
    )
  ) {
    throw new APIError('BAD_REQUEST', {
      message: `Seats must be a whole number from 1 to ${MAX_CHECKOUT_SEATS}.`,
    })
  }
}

/**
 * Refuse any plan change while the account's own Pro plan is in its free trial. A trial's allowance
 * is a fixed cap counted per billing period, and a price change restarts Stripe's period, so a
 * change during the trial would start the cap over. A Team upgrade would also keep the trial,
 * running the team free without the trial's cap.
 */
async function assertNoPersonalTrial(userId: string): Promise<void> {
  const trialing = await db
    .select({ plan: subscription.plan })
    .from(subscription)
    .where(and(eq(subscription.referenceId, userId), eq(subscription.status, 'trialing')))
  if (!trialing.some((row) => isPro(row.plan))) return

  logger.warn('Blocking plan change - personal plan is in its free trial', { userId })
  throw new APIError('CONFLICT', { message: TRIAL_PLAN_CHANGE_MESSAGE })
}

/** Why a plan change is refused during a free trial, and how to get past it. */
export const TRIAL_PLAN_CHANGE_MESSAGE =
  'Your plan can change once your Pro free trial ends. End the trial from Settings > Billing (restore it first if you canceled it), or wait for it to end, then change your plan.'

/**
 * Classify a `/subscription/upgrade` request as a personal checkout using
 * the same reference resolution as the Better Auth Stripe plugin
 * (`@better-auth/stripe` 1.6.23, `referenceMiddleware` — classification
 * unchanged from 1.6.13; 1.6.23 only moved the resolved `referenceId` into
 * the middleware return value): an explicit `referenceId` defines the
 * reference (personal iff it is the session user); without one, the
 * reference defaults to the user unless `customerType: 'organization'`
 * selects the session's active organization.
 *
 * This mirror exists because the plugin does not expose its resolution and
 * skips `authorizeReference` for personal references entirely. Re-verify
 * against the plugin's `referenceMiddleware`/`getReferenceId` when
 * upgrading better-auth.
 */
export function isPersonalCheckoutRequest(
  body: { referenceId?: unknown; customerType?: unknown },
  sessionUserId: string
): boolean {
  if (body.referenceId) return body.referenceId === sessionUserId
  return body.customerType !== 'organization'
}

/**
 * Guard for personal (user-referenced) checkouts on `/subscription/upgrade`.
 *
 * Blocks an account AWS Marketplace bills, a bound, incomplete Stripe
 * subscription, a member already covered by an entitled organization
 * subscription, and any plan change during a Pro free trial
 * ({@link assertNoPersonalTrial}). Throws {@link APIError} with a user-facing message; the
 * checkout UI surfaces it as-is.
 *
 * Called from the Better Auth `hooks.before` middleware, NOT from
 * `authorizeReference`: the Stripe plugin skips `authorizeReference`
 * entirely when the reference is the session user, so this is the only
 * enforcement point that personal checkouts actually pass through.
 *
 * Fails closed: when coverage cannot be determined, the checkout is
 * rejected rather than risking a duplicate subscription.
 */
export async function assertPersonalCheckoutAllowed(userId: string): Promise<void> {
  await assertNotBilledThroughMarketplace(userId)
  await assertNoBoundIncompleteSubscription(userId)
  await assertNoPersonalTrial(userId)

  const coverage = await getOrganizationCoverageForMember(userId)

  if (coverage.status === 'covered') {
    logger.warn(
      'Blocking personal checkout - user is already covered by an organization subscription',
      { userId, organizationId: coverage.organizationId }
    )
    throw new APIError('FORBIDDEN', {
      message:
        "You're already covered by your organization's plan, so a personal plan would bill you twice. Manage your plan from the organization's billing settings.",
    })
  }

  if (coverage.status === 'unknown') {
    logger.error(
      'Blocking personal checkout - could not verify organization coverage; failing closed',
      { userId }
    )
    throw new APIError('SERVICE_UNAVAILABLE', {
      message: 'We could not verify your billing status. Please try again in a moment.',
    })
  }
}

/** The policy change each Better Auth subscription action makes. */
const SELF_SERVE_CHANGES: Partial<Record<string, keyof BillingPolicy['changes']>> = {
  'cancel-subscription': 'cancelAtPeriodEnd',
  'restore-subscription': 'restore',
  'upgrade-subscription': 'checkout',
}

/**
 * The changes the organization's billing policy allows, read under the organization mutation lock
 * so a sponsorship whose issue is in flight is seen.
 */
async function readOrganizationChanges(organizationId: string): Promise<BillingPolicy['changes']> {
  try {
    return await db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, organizationId)
      return (await getOrganizationBillingPolicy(tx, organizationId)).policy.changes
    })
  } catch (error) {
    // The organization lock timed out behind another change: a retry, not a server error.
    if (getPostgresErrorCode(error) !== '55P03') throw error
    throw new APIError('SERVICE_UNAVAILABLE', {
      message: "The organization's billing is being changed. Please try again in a moment.",
    })
  }
}

/**
 * Check if a user is authorized to manage billing for a given reference ID.
 * Only invoked for organization references — the Stripe plugin skips this
 * callback when the reference is the session user itself (personal
 * checkouts are guarded by {@link assertPersonalCheckoutAllowed} in the
 * `hooks.before` middleware instead).
 *
 * For `upgrade-subscription` (checkout) this enforces, each thrown as an
 * {@link APIError} with a descriptive message so callers see the real
 * reason instead of a generic "Unauthorized":
 * - An organization AWS Marketplace bills cannot check out through Stripe.
 * - Organizations can only check out Team or Enterprise plans — a `pro_*`
 *   plan can never become org-referenced.
 * - A bound, incomplete Stripe subscription must finish before another
 *   checkout can start.
 * - Organizations cannot start a checkout while they already have an
 *   active subscription (prevents duplicates).
 * - Checkout is deferred while an Enterprise issuance is unresolved.
 */
export async function authorizeSubscriptionReference(
  userId: string,
  referenceId: string,
  action?: string,
  plan?: string
): Promise<boolean> {
  if (!isOrgScopedSubscription({ referenceId }, userId)) {
    return true
  }

  // Membership first, so the organization's billing state is never revealed to an outsider.
  if (!(await isOrganizationOwnerOrAdmin(userId, referenceId))) {
    return false
  }

  if (action === 'upgrade-subscription') {
    await assertNotBilledThroughMarketplace(referenceId)
  }

  if (action === 'upgrade-subscription' && !isOrgPlan(normalizeCheckoutPlan(plan))) {
    logger.warn('Blocking checkout - organizations can only subscribe to Team or Enterprise', {
      userId,
      referenceId,
      plan: plan ?? null,
    })
    throw new APIError('FORBIDDEN', {
      message: 'Organizations can only subscribe to Team or Enterprise plans.',
    })
  }

  if (action === 'upgrade-subscription') {
    await assertNoBoundIncompleteSubscription(referenceId)
  }

  // A sponsorship ends on the date an admin set: canceling it would rewrite that end date as a
  // period-end cancel, restoring it would clear it, and a checkout during its issue would reuse its
  // incomplete row. Better Auth writes its checkout row outside this lock, so this is admission,
  // not the fence: the issue itself refuses an org that already holds a live subscription row.
  const change = SELF_SERVE_CHANGES[action ?? '']
  if (change && !(await readOrganizationChanges(referenceId))[change]) {
    logger.warn('Blocking self-service change to a sponsored subscription', {
      userId,
      referenceId,
      action,
    })
    throw new APIError('FORBIDDEN', {
      message: 'This organization is on a sponsored plan. Contact support to change or extend it.',
    })
  }

  if (action === 'upgrade-subscription' && (await hasPaidSubscription(referenceId))) {
    logger.warn('Blocking checkout - active subscription already exists for organization', {
      userId,
      referenceId,
    })
    throw new APIError('CONFLICT', {
      message:
        'This organization already has an active subscription. Manage it from the billing settings.',
    })
  }

  if (action === 'upgrade-subscription') {
    try {
      // This is an early checkout admission check, not the transactional
      // fence: canonical Sim-side entitlement conversion paths re-check under
      // the organization mutation lock before changing local billing state.
      await assertNoUnresolvedEnterpriseIssuance(db, referenceId)
    } catch (error) {
      if (!(error instanceof EnterpriseIssuanceInProgressError)) throw error
      logger.warn('Blocking checkout - Enterprise issuance is unfinished for organization', {
        userId,
        referenceId,
      })
      throw new APIError('CONFLICT', {
        message:
          'This organization has an Enterprise plan setup in progress. Please try again in a few minutes or contact support.',
      })
    }
  }

  return true
}

/**
 * Puts back the plan and seats Better Auth wrote over a sponsorship's row: the plan from its
 * Stripe price, and the seats from the sponsorship, which they follow.
 */
async function restoreSponsoredTerms(
  subscriptionId: string,
  stripeSubscriptionId: string,
  sponsorship: { kind: SponsorshipKind; seats: number }
): Promise<void> {
  const live = await requireStripeClient().subscriptions.retrieve(stripeSubscriptionId)
  const { planFromStripe } = resolvePlanFromStripeSubscription(live)
  // An Enterprise pilot is priced per customer, so no catalog price names its plan, and its row's
  // seat column is always 1: its seats live in its contract metadata.
  const enterprise = sponsorship.kind === 'enterprise'
  const plan = planFromStripe ?? (enterprise ? 'enterprise' : null)
  await db
    .update(subscription)
    .set({ ...(plan ? { plan } : {}), seats: enterprise ? 1 : sponsorship.seats })
    .where(eq(subscription.id, subscriptionId))
}

/**
 * Refuses a checkout that would bind to a sponsorship's row. Better Auth reuses an organization's
 * `incomplete` row for a new Checkout, and a sponsorship's row stays `incomplete` until its issue
 * activates it; {@link authorizeSubscriptionReference} runs before Better Auth reads rows, so an
 * issue committing in between would otherwise hand its row to a paid Checkout. Better Auth calls
 * this after choosing the row and before creating the Checkout session.
 *
 * Better Auth has already written its plan and seats onto the row by then (the sponsorship record
 * is its own row, which Better Auth never touches). While the issue is pending, activation
 * overwrites them; once it has run, nothing else would, so this restores them before refusing.
 */
export async function assertCheckoutRowNotSponsored(subscriptionId: string): Promise<void> {
  const [row] = await db
    .select({
      stripeSubscriptionId: subscription.stripeSubscriptionId,
      sponsorship: subscriptionSponsorship,
    })
    .from(subscription)
    .innerJoin(subscriptionSponsorship, eq(subscriptionSponsorship.subscriptionId, subscription.id))
    .where(eq(subscription.id, subscriptionId))
    .limit(1)
  const kind = billingPolicy(null, row?.sponsorship).sponsorship
  if (row && kind) {
    logger.warn('Blocking checkout onto a sponsored subscription row', { subscriptionId })
    if (row.stripeSubscriptionId) {
      // A failed restore must not turn the refusal into a raw error; the row is logged for repair.
      await restoreSponsoredTerms(subscriptionId, row.stripeSubscriptionId, {
        kind,
        seats: row.sponsorship.seats,
      }).catch((error: unknown) => {
        logger.error('Could not restore sponsored plan and seats after a refused checkout', {
          subscriptionId,
          error: toError(error).message,
        })
      })
    }
    throw new APIError('FORBIDDEN', {
      message: 'This organization is on a sponsored plan. Contact support to change or extend it.',
    })
  }
}
