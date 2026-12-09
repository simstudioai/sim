import { subscription } from '@sim/db/schema'
import { and, eq, isNull, notInArray, or } from 'drizzle-orm'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { isEnterprise } from '@/lib/billing/plan-helpers'
import {
  isSponsoredSubscription,
  TERMINAL_SUBSCRIPTION_STATUSES,
} from '@/lib/billing/subscriptions/utils'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'

/**
 * Whether the reference holds a live sponsorship, including one still being issued: its row is
 * `incomplete` until the issue operation activates it, so entitled-status reads miss it. Takes the
 * organization mutation lock first (re-entrant when the caller holds it), so the answer agrees with
 * an issue in flight.
 */
export async function hasLiveSponsorship(
  tx: DbTransaction,
  organizationId: string
): Promise<boolean> {
  return (await getLiveSponsorshipKind(tx, organizationId)) !== null
}

/** Why an admin cannot set a sponsored Team's usage limit directly. */
export const SPONSORED_TEAM_LIMIT_EDIT_REFUSAL =
  "A sponsored Team's usage limit is its allowance plus prepaid credit; grant credit to raise it"

/**
 * Which kind of sponsorship the reference holds, under the same lock and statuses as
 * {@link hasLiveSponsorship}: a sponsored Team spends prepaid credit on usage past its allowance,
 * while a sponsored Enterprise pilot's credit waits for a paid contract.
 */
export async function getLiveSponsorshipKind(
  tx: DbTransaction,
  organizationId: string
): Promise<SponsorshipKind | null> {
  await acquireOrganizationMutationLock(tx, organizationId)
  // An unrecorded status is not known to have ended, so it still counts as live.
  const sponsored = await selectLiveSponsoredRow(tx, organizationId, {
    includeUnrecordedStatus: true,
  })
  return sponsored ? sponsorshipKind(sponsored) : null
}

export type SponsorshipKind = 'team' | 'enterprise'

export function sponsorshipKind(row: { plan: string }): SponsorshipKind {
  return isEnterprise(row.plan) ? 'enterprise' : 'team'
}

/**
 * The organization's live sponsored subscription row, if any: a sponsored row whose status is not
 * terminal. `forUpdate` row-locks the organization's nonterminal rows; `includeUnrecordedStatus`
 * also counts a row whose status was never recorded.
 */
export async function selectLiveSponsoredRow(
  executor: DbOrTx,
  organizationId: string,
  options: { forUpdate?: boolean; includeUnrecordedStatus?: boolean } = {}
): Promise<typeof subscription.$inferSelect | null> {
  const nonterminal = notInArray(subscription.status, [...TERMINAL_SUBSCRIPTION_STATUSES])
  const query = executor
    .select()
    .from(subscription)
    .where(
      and(
        eq(subscription.referenceId, organizationId),
        options.includeUnrecordedStatus ? or(isNull(subscription.status), nonterminal) : nonterminal
      )
    )
  const rows = options.forUpdate ? await query.for('update') : await query
  return rows.find(isSponsoredSubscription) ?? null
}
