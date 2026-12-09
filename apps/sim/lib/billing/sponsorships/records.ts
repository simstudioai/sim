import { subscription, subscriptionSponsorship } from '@sim/db/schema'
import { and, eq, isNull, notInArray, or } from 'drizzle-orm'
import type { SponsorshipKind } from '@/lib/billing/subscriptions/policy'
import { TERMINAL_SUBSCRIPTION_STATUSES } from '@/lib/billing/subscriptions/utils'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'

/** A sponsorship's row: the source of truth for its lifecycle. */
export type SubscriptionSponsorship = typeof subscriptionSponsorship.$inferSelect

type SubscriptionRow = typeof subscription.$inferSelect

/** A live sponsorship and the subscription row it sponsors. */
export interface LiveSponsorship {
  subscription: SubscriptionRow
  sponsorship: SubscriptionSponsorship
}

/** Why an admin cannot set a sponsored Team's usage limit directly. */
export const SPONSORED_TEAM_LIMIT_EDIT_REFUSAL =
  "A sponsored Team's usage limit is its allowance plus prepaid credit; grant credit to raise it"

/** The sponsorship kind a sponsorship row records. */
export function sponsorshipKind(sponsorship: { kind: string }): SponsorshipKind {
  return sponsorship.kind === 'enterprise' ? 'enterprise' : 'team'
}

/**
 * Where the sponsored phase ended, or is to end: once the paid phase started, when Stripe started
 * it (`continuedAt`), which a change of end date that never reached Stripe leaves apart from the
 * recorded end; before that, the recorded end.
 */
export function sponsoredPhaseEnd(
  sponsorship: Pick<SubscriptionSponsorship, 'continuedAt' | 'endsAt'>
): Date {
  return sponsorship.continuedAt ?? sponsorship.endsAt
}

/**
 * Whether a Team's billing period ending at `periodEnd` was sponsored, so its usage past the
 * allowance is paid from prepaid credit, never invoiced. Follows Stripe's actual boundary: until
 * the paid phase starts every period is sponsored, since Stripe still bills on the coupon whatever
 * end date is pending; after it, only a period ending by the paid phase's start is. The single
 * answer for cycle close and the deletion settlement.
 */
export function sponsoredTeamPeriod(
  sponsorship: Pick<SubscriptionSponsorship, 'kind' | 'continuedAt'> | null,
  periodEnd: Date
): boolean {
  if (!sponsorship || sponsorshipKind(sponsorship) !== 'team') return false
  if (!sponsorship.continuedAt) return true
  // Stripe periods start and end on whole seconds.
  return toSeconds(periodEnd) <= toSeconds(sponsorship.continuedAt)
}

function toSeconds(date: Date): number {
  return Math.floor(date.getTime() / 1000)
}

/**
 * The organization's live sponsorship: one whose paid phase has not started, on a subscription
 * whose status is not terminal. `forUpdate` row-locks the sponsorship and its subscription;
 * `includeUnrecordedStatus` also counts a subscription whose status was never recorded, since an
 * unrecorded status is not known to have ended.
 */
export async function selectLiveSponsorship(
  executor: DbOrTx,
  organizationId: string,
  options: { forUpdate?: boolean; includeUnrecordedStatus?: boolean } = {}
): Promise<LiveSponsorship | null> {
  const nonterminal = notInArray(subscription.status, [...TERMINAL_SUBSCRIPTION_STATUSES])
  const query = executor
    .select({ subscription, sponsorship: subscriptionSponsorship })
    .from(subscriptionSponsorship)
    .innerJoin(subscription, eq(subscription.id, subscriptionSponsorship.subscriptionId))
    .where(
      and(
        eq(subscriptionSponsorship.organizationId, organizationId),
        isNull(subscriptionSponsorship.continuedAt),
        options.includeUnrecordedStatus ? or(isNull(subscription.status), nonterminal) : nonterminal
      )
    )
    .limit(1)
  const [row] = options.forUpdate ? await query.for('update') : await query
  return row ?? null
}

/** The sponsorship row of one subscription, or null when it was never sponsored. */
export async function selectSponsorship(
  executor: DbOrTx,
  subscriptionId: string,
  options: { forUpdate?: boolean } = {}
): Promise<SubscriptionSponsorship | null> {
  const query = executor
    .select()
    .from(subscriptionSponsorship)
    .where(eq(subscriptionSponsorship.subscriptionId, subscriptionId))
    .limit(1)
  const [row] = options.forUpdate ? await query.for('update') : await query
  return row ?? null
}

/**
 * Records a sponsorship for a subscription row written in the same transaction. Repeating it for
 * the same subscription leaves the first record, and its lifecycle, as it is.
 */
export async function insertSponsorship(
  tx: DbTransaction,
  values: {
    subscriptionId: string
    organizationId: string
    kind: SponsorshipKind
    seats: number
    endsAt: Date
  }
): Promise<void> {
  await tx
    .insert(subscriptionSponsorship)
    .values({ ...values, originalEndsAt: values.endsAt })
    .onConflictDoNothing({ target: subscriptionSponsorship.subscriptionId })
}
