import { subscription } from '@sim/db/schema'
import { and, eq, isNull, notInArray, or } from 'drizzle-orm'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { isEnterprise } from '@/lib/billing/plan-helpers'
import {
  isSponsoredSubscription,
  TERMINAL_SUBSCRIPTION_STATUSES,
} from '@/lib/billing/subscriptions/utils'
import type { DbTransaction } from '@/lib/db/types'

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
): Promise<'team' | 'enterprise' | null> {
  await acquireOrganizationMutationLock(tx, organizationId)
  const rows = await tx
    .select({ plan: subscription.plan, metadata: subscription.metadata })
    .from(subscription)
    .where(
      and(
        eq(subscription.referenceId, organizationId),
        // An unrecorded status is not known to have ended, so it still counts as live.
        or(
          isNull(subscription.status),
          notInArray(subscription.status, [...TERMINAL_SUBSCRIPTION_STATUSES])
        )
      )
    )
  const sponsored = rows.find(isSponsoredSubscription)
  if (!sponsored) return null
  return isEnterprise(sponsored.plan) ? 'enterprise' : 'team'
}
