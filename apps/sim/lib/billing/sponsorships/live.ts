import { db } from '@sim/db'
import { subscription } from '@sim/db/schema'
import { and, eq, notInArray } from 'drizzle-orm'
import {
  isSponsoredSubscription,
  TERMINAL_SUBSCRIPTION_STATUSES,
} from '@/lib/billing/subscriptions/utils'
import type { DbOrTx } from '@/lib/db/types'

/**
 * Whether the reference holds a live sponsorship, including one still being issued: its row is
 * `incomplete` until the issue operation activates it, so entitled-status reads miss it. Read under
 * the organization mutation lock to agree with an issue in flight.
 */
export async function hasLiveSponsorship(
  referenceId: string,
  executor: DbOrTx = db
): Promise<boolean> {
  const rows = await executor
    .select({ metadata: subscription.metadata })
    .from(subscription)
    .where(
      and(
        eq(subscription.referenceId, referenceId),
        notInArray(subscription.status, [...TERMINAL_SUBSCRIPTION_STATUSES])
      )
    )
  return rows.some(isSponsoredSubscription)
}
