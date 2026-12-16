import type { subscription } from '@sim/db/schema'

export function toAdminSubscription(row: typeof subscription.$inferSelect) {
  return {
    id: row.id,
    plan: row.plan,
    referenceId: row.referenceId,
    stripeCustomerId: row.stripeCustomerId,
    stripeSubscriptionId: row.stripeSubscriptionId,
    status: row.status,
    periodStart: row.periodStart?.toISOString() ?? null,
    periodEnd: row.periodEnd?.toISOString() ?? null,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    seats: row.seats,
    trialStart: row.trialStart?.toISOString() ?? null,
    trialEnd: row.trialEnd?.toISOString() ?? null,
    metadata: row.metadata,
  }
}
