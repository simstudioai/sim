import { subscription } from '@sim/db/schema'
import { and, eq, notInArray } from 'drizzle-orm'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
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
  await acquireOrganizationMutationLock(tx, organizationId)
  const rows = await tx
    .select({ metadata: subscription.metadata })
    .from(subscription)
    .where(
      and(
        eq(subscription.referenceId, organizationId),
        notInArray(subscription.status, [...TERMINAL_SUBSCRIPTION_STATUSES])
      )
    )
  return rows.some(isSponsoredSubscription)
}
