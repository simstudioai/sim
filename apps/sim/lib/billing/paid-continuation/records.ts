import { db } from '@sim/db'
import { sponsorshipPaidContinuation, subscription } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'

/** Called under S3's organization mutation lock, including before a Stripe subscription exists. */
export async function assertNoPaidContinuationIntent(executor: DbOrTx, sponsorshipId: string) {
  const [row] = await executor
    .select()
    .from(sponsorshipPaidContinuation)
    .where(eq(sponsorshipPaidContinuation.sponsorshipId, sponsorshipId))
    .limit(1)
  if (row && (row.pendingOperationId || row.consentedAt) && row.state !== 'cancelled')
    throw new OrchestrationError(
      'conflict',
      'Reconcile paid continuation before extending sponsorship'
    )
}

/** Initial invoice-paid receipt gates entry; the established replacement then uses its current paid period. */
export async function getPaidContinuationContext(
  organizationId: string,
  executor: DbOrTx = db,
  now = new Date()
) {
  const [row] = await executor
    .select()
    .from(sponsorshipPaidContinuation)
    .where(eq(sponsorshipPaidContinuation.organizationId, organizationId))
    .limit(1)
  if (!row) return { kind: 'unmanaged' as const }
  if (
    row.state !== 'active' ||
    !row.paidPeriodStart ||
    !row.paidPeriodEnd ||
    !row.stripeSubscriptionId
  )
    return { kind: 'pending' as const }
  const [paid] = await executor
    .select()
    .from(subscription)
    .where(
      and(
        eq(subscription.referenceId, organizationId),
        eq(subscription.stripeSubscriptionId, row.stripeSubscriptionId),
        eq(subscription.status, 'active')
      )
    )
    .limit(1)
  if (
    !paid ||
    !paid.periodStart ||
    !paid.periodEnd ||
    paid.periodStart > now ||
    paid.periodEnd <= now
  )
    return { kind: 'pending' as const }
  return { kind: 'paid' as const, subscription: paid, invoiceId: row.invoiceId }
}

/** Pending consent bounds S3 invitation admission until the paid replacement takes over. */
export async function getPaidContinuationSeatCap(
  organizationId: string,
  executor: DbOrTx = db
): Promise<number | null> {
  const [row] = await executor
    .select({
      seats: sponsorshipPaidContinuation.seats,
      state: sponsorshipPaidContinuation.state,
      consentedAt: sponsorshipPaidContinuation.consentedAt,
    })
    .from(sponsorshipPaidContinuation)
    .where(eq(sponsorshipPaidContinuation.organizationId, organizationId))
    .limit(1)
  return row?.consentedAt && row.state !== 'active' && row.state !== 'cancelled' ? row.seats : null
}
