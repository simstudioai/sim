import { isEnterprise, isPaid, isPro, isTeam } from '@/lib/billing/plan-helpers'
import {
  hasUsableSubscriptionStatus,
  isSelfServeEnterpriseMetadata,
  isTrialingSubscription,
  TERMINAL_SUBSCRIPTION_STATUSES,
} from '@/lib/billing/subscriptions/utils'

function isTerminal(status: string | null | undefined): boolean {
  return (TERMINAL_SUBSCRIPTION_STATUSES as readonly (string | null | undefined)[]).includes(status)
}

/** Which kind of plan a sponsorship covers: a Pro or Max for Teams plan, or an Enterprise pilot. */
export type SponsorshipKind = 'team' | 'enterprise'

/**
 * How a run's payer's usage limit is enforced while the run is under way:
 * - `strict`: nothing ever pays for spend past the limit (the free plan, a trial, a sponsorship).
 *   The standing is read from the ledger after every charge, and a standing that cannot be read
 *   stops the run.
 * - `none`: the run is left to admission and the cached cost-callback check. A paid plan's
 *   overage is billed; an Enterprise contract's flat price covers its usage, and admission refuses
 *   a new run once its limit is spent, so a run under way is never stopped mid-run.
 */
export type UsageCapEnforcement = 'strict' | 'none'

/**
 * How a subscription is billed and what may change it, answered once for every surface. Compute
 * it with {@link billingPolicy}; for an organization's governing terms, including a sponsorship
 * still being issued, read it with `getOrganizationBillingPolicy`.
 */
export interface BillingPolicy {
  /** The live sponsorship these terms run under, or null when none does. */
  sponsorship: SponsorshipKind | null
  /**
   * How an Enterprise plan is billed: `self-serve` bills seats and usage past the contract,
   * `contract` holds both to the contract (a sponsored pilot included). Null when not Enterprise.
   */
  enterprise: 'self-serve' | 'contract' | null
  /**
   * What pays for usage past the included allowance: `invoice` bills it as overage, `credit`
   * spends prepaid credit on it (a sponsored Team), and `none` lets nothing past the limit.
   */
  overage: 'invoice' | 'credit' | 'none'
  /**
   * Whether prepaid credit raises the usage limit. A sponsored Enterprise pilot's credit waits for
   * a paid contract.
   */
  creditCountsTowardLimit: boolean
  /**
   * How seats bound membership: `on-demand` adds a seat when someone joins, `fixed` refuses past
   * the seats bought or sponsored, and `baseline` admits past the contract's seats and trues them
   * up (a self-serve Enterprise contract).
   */
  seats: 'on-demand' | 'fixed' | 'baseline'
  /** Whether the customer may edit the usage limit: an active paid plan outside its trial. */
  usageLimitEditable: boolean
  /**
   * Which changes may be made outside the sponsorship lifecycle and the Sim team: a sponsorship
   * ends on the date an admin set, so a checkout, restore, period-end cancel, plan switch or
   * Stripe portal session would rewrite how it ends.
   */
  changes: {
    checkout: boolean
    restore: boolean
    cancelAtPeriodEnd: boolean
    switchPlan: boolean
    portal: boolean
    /** Whether a member's personal plan may move into the organization as its plan. */
    attachPersonalPlan: boolean
    /** Whether an admin may turn on Enterprise self-serve, which bills seats and usage past it. */
    adminSelfServe: boolean
  }
  /**
   * Whether an admin may set the usage limit from the dashboard. A sponsored Team's limit is its
   * allowance plus prepaid credit, and a pilot's is fixed by its terms.
   */
  adminLimitEditable: boolean
  /** How the limit is enforced mid-run ({@link UsageCapEnforcement}). */
  capEnforcement: UsageCapEnforcement
}

/** The subscription fields the policy reads. */
export interface BillingPolicySubscription {
  plan?: string | null
  status?: string | null
  metadata?: unknown
}

/** The sponsorship fields the policy reads; a continued sponsorship no longer governs. */
export interface BillingPolicySponsorship {
  kind: SponsorshipKind
  continuedAt: Date | null
}

/**
 * The {@link BillingPolicy} of a subscription and its sponsorship row (null when it has none). No
 * subscription is the free plan.
 */
export function billingPolicy(
  subscription: BillingPolicySubscription | null | undefined,
  sponsorship: BillingPolicySponsorship | null | undefined
): BillingPolicy {
  // A sponsorship governs only while it is live: not once its paid phase started, nor on a
  // subscription that ended.
  const sponsored =
    sponsorship && !sponsorship.continuedAt && !isTerminal(subscription?.status)
      ? sponsorship.kind
      : null
  const plan = subscription?.plan
  const enterprise = isEnterprise(plan)
    ? !sponsored && isSelfServeEnterpriseMetadata(subscription?.metadata)
      ? 'self-serve'
      : 'contract'
    : null
  // A paid plan outside its trial admits spend past its limit unless a contract or sponsorship
  // caps it; every other payer's limit is a hard cap.
  const admitsOverage = isPaid(plan) && !isTrialingSubscription(subscription)
  const hardCapped = sponsored !== null || enterprise === 'contract'
  const unsponsored = sponsored === null

  return {
    sponsorship: sponsored,
    enterprise,
    overage: sponsored === 'team' ? 'credit' : admitsOverage && !hardCapped ? 'invoice' : 'none',
    creditCountsTowardLimit: sponsored !== 'enterprise',
    seats: sponsored
      ? 'fixed'
      : enterprise === 'self-serve'
        ? 'baseline'
        : enterprise === 'contract'
          ? 'fixed'
          : 'on-demand',
    usageLimitEditable:
      unsponsored &&
      hasUsableSubscriptionStatus(subscription?.status) &&
      !isTrialingSubscription(subscription) &&
      (isPro(plan) || isTeam(plan) || enterprise === 'self-serve'),
    changes: {
      checkout: unsponsored,
      restore: unsponsored,
      cancelAtPeriodEnd: unsponsored,
      switchPlan: unsponsored && enterprise === null,
      portal: unsponsored,
      attachPersonalPlan: unsponsored,
      adminSelfServe: unsponsored,
    },
    adminLimitEditable: unsponsored,
    capEnforcement: !admitsOverage || sponsored !== null ? 'strict' : 'none',
  }
}

/**
 * Why a self-serve plan switch is refused, or null when the subscription may switch: a
 * sponsorship's plan, interval and allowance are fixed by the admin who issued it, and an
 * Enterprise contract's by its terms.
 */
export function planSwitchRefusal(
  subscription: BillingPolicySubscription | null,
  sponsorship: BillingPolicySponsorship | null
): string | null {
  const policy = billingPolicy(subscription, sponsorship)
  if (policy.changes.switchPlan) return null
  return policy.sponsorship
    ? 'Sponsored plan changes must be handled via support'
    : 'Enterprise plan changes must be handled via support'
}

/**
 * The seats a subscription holds while a sponsorship governs it: the ones the sponsorship was
 * issued with, whatever an older release or a stale webhook left on the row. Null when no
 * sponsorship governs, so the caller counts seats its own way.
 */
export function sponsoredSeatCount(
  subscription: BillingPolicySubscription | null | undefined,
  sponsorship: (BillingPolicySponsorship & { seats: number }) | null | undefined
): number | null {
  return billingPolicy(subscription, sponsorship).sponsorship && sponsorship
    ? sponsorship.seats
    : null
}

/**
 * The quantity a sponsorship's Stripe item and subscription row carry: its seats, except an
 * Enterprise pilot, which is billed one contract unit with its seats in its metadata.
 */
export function sponsoredStripeQuantity(sponsorship: {
  kind: SponsorshipKind
  seats: number
}): number {
  return sponsorship.kind === 'enterprise' ? 1 : sponsorship.seats
}
