/**
 * Billing and cost constants shared between client and server code
 */

/**
 * Fallback free credits (in dollars) when env var is not set
 */
export const DEFAULT_FREE_CREDITS = 5

/**
 * Default per-user minimum limits (in dollars) for paid plans when env vars are absent.
 * These are intentionally kept at legacy pricing ($20 Pro, $40 Team) for backward
 * compatibility with existing subscribers on the old plan names ('pro', 'team').
 * New tiered plans (pro_6000, team_25000, etc.) derive their limits from CREDIT_TIERS.
 */
export const DEFAULT_PRO_TIER_COST_LIMIT = 20
export const DEFAULT_TEAM_TIER_COST_LIMIT = 40
export const DEFAULT_ENTERPRISE_TIER_COST_LIMIT = 200

/**
 * Length of the Pro free trial a new subscriber gets at checkout. Stripe collects a card up front
 * and charges it when the trial ends unless the subscriber cancels first.
 */
export const PRO_TRIAL_DAYS = 14

/**
 * Usage a Pro trial may spend, in dollars (1,000 credits). A trial holds this fixed cap instead of
 * the plan's included credits, with no weekly refresh and no on-demand usage, so a trial costs at
 * most this much before the subscriber pays.
 */
export const PRO_TRIAL_USAGE_LIMIT_DOLLARS = 5

/**
 * Base charge applied to every workflow execution
 * This charge is applied regardless of whether the workflow uses AI models
 */
export const BASE_EXECUTION_CHARGE = 0.005

/**
 * Fixed cost for search tool invocation (in dollars)
 */
export const SEARCH_TOOL_COST = 0.01

/**
 * Default threshold (in dollars) for incremental overage billing
 * When unbilled overage reaches this amount, an invoice item is created
 */
export const DEFAULT_OVERAGE_THRESHOLD = 100

/**
 * Maximum time to wait on billing coordination row locks before retrying later.
 */
export const BILLING_LOCK_TIMEOUT_MS = 5_000

/**
 * Bound on one ledger sum. A large payer's period covers millions of rows, and from a cold
 * cache or under heavy I/O the sum can run for tens of seconds; past this the database ends it
 * and the read fails, so a caller that admits on the sum fails closed rather than waiting
 * without limit. The usage gate derives its coalescing deadline from this bound, so the sum
 * always ends at the database before the gate gives up on it.
 */
export const USAGE_LEDGER_STATEMENT_TIMEOUT_MS = 60_000

/**
 * How long an organization billing display (the billing summary, the billing overview and its
 * member page) waits for the payer's ledger sums. Their other reads are indexed lookups, so this
 * keeps the response inside five seconds for a payer of any size; past it the summary is served
 * with its usage unknown and the overview answers that billing is temporarily unavailable.
 */
export const BILLING_DISPLAY_USAGE_BUDGET_MS = 4_000

/**
 * Available credit tiers. Each tier maps a credit amount to the underlying dollar
 * cost and carries that tier's fixed weekly refresh allowance.
 * 1 credit = $0.005, so credits = dollars * 200.
 *
 * `weeklyRefreshCredits` is a fixed per-tier amount, NOT a rate. Which plans map
 * to which allowance (legacy plans, seat scaling, free/enterprise exclusion) is
 * owned by `getPlanWeeklyRefreshDollars` in `@/lib/billing/plan-helpers`.
 */
export const PRO_CREDIT_TIER = {
  credits: 6000,
  dollars: 25,
  weeklyRefreshCredits: 2000,
  name: 'Pro',
} as const
export const MAX_CREDIT_TIER = {
  credits: 25000,
  dollars: 100,
  weeklyRefreshCredits: 4000,
  name: 'Max',
} as const

export const CREDIT_TIERS = [PRO_CREDIT_TIER, MAX_CREDIT_TIER] as const

/**
 * Credit allocation at which a paid plan enters the Max tier.
 *
 * Derived from the tier table above so the threshold can never drift from it.
 * Do not re-spell this number: every "is this Max?" decision goes through
 * `isMaxTier` in `@/lib/billing/plan-helpers`, which reads this constant. The
 * server feature gates and the client `hasUsableMaxAccess` derivation share that
 * predicate precisely so the UI can never offer a feature the API refuses.
 */
export const MAX_TIER_CREDITS = MAX_CREDIT_TIER.credits

/**
 * Credits granted per dollar of plan spend. A credit is $0.005, so a dollar
 * buys 200 — the conversion behind both free-tier and weekly-refresh credits.
 */
export const CREDITS_PER_DOLLAR = 200

/**
 * Annual subscribers pay 15% less than the equivalent monthly plan
 * but receive the same included credits: twelve months of them for the yearly
 * billing period (see `getPlanPricing`). The Stripe annual price is
 * `monthlyDollars * 12 * (1 - ANNUAL_DISCOUNT_RATE)`.
 */
export const ANNUAL_DISCOUNT_RATE = 0.15

/**
 * Dollar value used as the usage limit when on-demand billing is enabled.
 * Effectively unlimited — any limit >= this threshold is treated as uncapped.
 */
export const ON_DEMAND_UNLIMITED = 999999

/** Shown when usage could not be read, instead of a limit the read never measured. */
export const USAGE_UNAVAILABLE_MESSAGE =
  'Usage could not be verified right now. Please try again in a moment.'

/**
 * Payment terms, in days, for every invoice emailed to a customer who pays by invoice: Enterprise
 * contracts, and the overage, true-up, and final invoices billed on top of them.
 */
export const INVOICE_DAYS_UNTIL_DUE = 30

/** Average calendar month in milliseconds, for pricing a billing period by its months. */
export const AVERAGE_MONTH_MS = 30.44 * 24 * 60 * 60 * 1000

/**
 * Checkout metadata key a Pro checkout sets to skip the free trial. Honored only for an account
 * whose trial was canceled for a prepaid card, the one case a trial checkout can never complete.
 * Better Auth also copies checkout metadata onto the Stripe subscription, so the key stays there.
 */
export const SKIP_PRO_TRIAL_METADATA_KEY = 'skipTrial'
