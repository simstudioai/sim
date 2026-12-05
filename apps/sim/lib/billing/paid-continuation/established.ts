import { db } from '@sim/db'
import { type sponsorshipPaidContinuation, subscription } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { syncSubscriptionUsageLimits } from '@/lib/billing/organization'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { assertOwned, providerId } from '@/lib/billing/paid-continuation/provider'
import { isTeam } from '@/lib/billing/plan-helpers'
import { getPlanByPriceId } from '@/lib/billing/plans'
import { requireStripeClient } from '@/lib/billing/stripe-client'

/**
 * Once the first invoice has been paid, renewals and authorized plan/seat changes are ordinary
 * paid billing. Preserve the initial consent/paid receipt; do not pin future invoices to its price.
 * Read Stripe afresh so delayed events cannot roll back the current subscription projection.
 */
export async function syncEstablishedPaidContinuation(
  row: typeof sponsorshipPaidContinuation.$inferSelect
) {
  if (
    !row.customerId ||
    !row.stripeSubscriptionId ||
    !row.invoiceId ||
    !row.paidPeriodStart ||
    !row.paidPeriodEnd
  )
    throw new Error('Initial paid activation receipt is incomplete')
  const scope = and(
    eq(subscription.referenceId, row.organizationId),
    eq(subscription.stripeSubscriptionId, row.stripeSubscriptionId)
  )
  const fields = {
    plan: subscription.plan,
    seats: subscription.seats,
    status: subscription.status,
    periodStart: subscription.periodStart,
    periodEnd: subscription.periodEnd,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    cancelAt: subscription.cancelAt,
    canceledAt: subscription.canceledAt,
    endedAt: subscription.endedAt,
  }
  const [before] = await db.select(fields).from(subscription).where(scope).limit(1)
  if (!before) throw new Error('Confirmed paid subscription projection is missing')
  const current = await requireStripeClient().subscriptions.retrieve(row.stripeSubscriptionId)
  assertOwned(current, { ...row, customerId: row.customerId })
  const item = current.items.data[0]
  const plan = getPlanByPriceId(item?.price.id ?? '')
  if (current.items.data.length !== 1 || !plan || !isTeam(plan.name) || !item.quantity)
    throw new Error('Established replacement is not a configured Team subscription')
  const invoiceId = providerId(current.latest_invoice)
  const invoice = invoiceId
    ? await requireStripeClient().invoices.retrieve(invoiceId, {
        expand: ['payments.data.payment.payment_intent'],
      })
    : null
  if (
    invoice &&
    (providerId(invoice.customer) !== row.customerId ||
      providerId(invoice.parent?.subscription_details?.subscription) !== current.id)
  )
    throw new Error('Established invoice ownership mismatch')
  const intent = invoice?.payments?.data[0]?.payment.payment_intent
  const payment =
    typeof intent === 'string'
      ? await requireStripeClient().paymentIntents.retrieve(intent)
      : intent
  const failedCollection =
    invoice?.status === 'open' &&
    (invoice.amount_remaining ?? 0) > 0 &&
    payment &&
    ['requires_payment_method', 'requires_action', 'requires_confirmation'].includes(payment.status)
  /** Keep collection failure org-scoped; generic invoice handlers toggle personal user flags. */
  const status = current.status === 'active' && failedCollection ? 'past_due' : current.status
  const updated = await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, row.organizationId)
    const [locked] = await tx.select(fields).from(subscription).where(scope).for('update').limit(1)
    if (JSON.stringify(locked) !== JSON.stringify(before))
      throw new Error('Established subscription changed during provider read; retry current state')
    const [saved] = await tx
      .update(subscription)
      .set({
        plan: plan.name,
        seats: item.quantity,
        status,
        periodStart: new Date(item.current_period_start * 1000),
        periodEnd: new Date(item.current_period_end * 1000),
        billingInterval: item.price.recurring?.interval ?? 'month',
        stripeScheduleId: providerId(current.schedule),
        cancelAtPeriodEnd: current.cancel_at_period_end,
        cancelAt: current.cancel_at ? new Date(current.cancel_at * 1000) : null,
        canceledAt: current.canceled_at ? new Date(current.canceled_at * 1000) : null,
        endedAt: current.ended_at ? new Date(current.ended_at * 1000) : null,
      })
      .where(
        and(
          eq(subscription.referenceId, row.organizationId),
          eq(subscription.stripeSubscriptionId, current.id)
        )
      )
      .returning()
    if (!saved) throw new Error('Confirmed paid subscription projection is missing')
    return saved
  })
  if (status === 'active') await syncSubscriptionUsageLimits(updated)
}
