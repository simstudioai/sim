import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { member, subscription, subscriptionSponsorship } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, count, desc, eq, getTableColumns, inArray } from 'drizzle-orm'
import { syncSubscriptionUsageLimits } from '@/lib/billing/organization'
import { isTeam } from '@/lib/billing/plan-helpers'
import { sponsoredSeatCount } from '@/lib/billing/subscriptions/policy'
import { ENTITLED_SUBSCRIPTION_STATUSES } from '@/lib/billing/subscriptions/utils'
import {
  enqueueSubscriptionSeatsSync,
  readCommittedSeats,
} from '@/lib/billing/webhooks/subscription-sync'
import { isBillingEnabled } from '@/lib/core/config/env-flags'
import type { DbTransaction } from '@/lib/db/types'
import { captureServerEvent } from '@/lib/posthog/server'

const logger = createLogger('OrganizationSeats')

export interface ReconcileOrganizationSeatsResult {
  /**
   * True only when the seat count changed. Repairing a row the Stripe plugin left stale, back to
   * the committed count, still rewrites the row and re-records the sync (`outboxEventId` is set)
   * but reports false and records no seat audit or analytics event.
   */
  changed: boolean
  previousSeats?: number
  seats?: number
  reason?: string
  outboxEventId?: string
}

interface ReconcileOrganizationSeatsParams {
  organizationId: string
  reason: string
  /** Restrict reconciliation to an already-resolved entitled organization subscription. */
  subscriptionId?: string
  /**
   * Real `user.id` of the actor whose action triggered this reconcile, used to
   * attribute the seat-change audit log and analytics event. Omit for system
   * reconciles (e.g. the seat-drift sweep) that have no acting user; the audit
   * is then skipped and analytics fall back to the organization id.
   */
  actorId?: string
}

async function countMemberSeats(tx: DbTransaction, organizationId: string): Promise<number> {
  const [memberCountRow] = await tx
    .select({ value: count() })
    .from(member)
    .where(eq(member.organizationId, organizationId))
  return Math.max(1, memberCountRow?.value ?? 1)
}

/**
 * Reconcile a Team organization's seat count to its current member count (or, for a live
 * sponsorship, to the seats it was issued with) and
 * enqueue an outbox event to push the change to Stripe. This is the single
 * seat-accounting path for both joins and removals: paid seats always equal
 * the number of organization members.
 *
 * The DB write and the outbox enqueue commit atomically; the actual Stripe
 * charge/credit (proration via `always_invoice`) happens asynchronously in the
 * seat-sync handler. A failed charge surfaces through Stripe dunning and blocks
 * the org via the existing billing-blocked system rather than under this lock.
 * Concurrent joins/removals serialize on the subscription row's `FOR UPDATE`
 * lock and each reconciles to the live member count, so the final seat count is
 * always correct regardless of interleaving.
 */
export async function reconcileOrganizationSeats({
  organizationId,
  reason,
  subscriptionId,
  actorId,
}: ReconcileOrganizationSeatsParams): Promise<ReconcileOrganizationSeatsResult> {
  if (!isBillingEnabled) {
    return { changed: false, reason: 'Billing is not enabled' }
  }

  type ReconcileOutcome =
    | { kind: 'skip'; reason: string }
    | { kind: 'noop'; seats: number }
    | {
        kind: 'changed'
        previousSeats: number
        seats: number
        outboxEventId: string
        sync: {
          id: string
          plan: string
          status: string | null
          billingInterval: string | null
          metadata: unknown
          periodStart: Date | null
          allowancePeriodStart: Date | null
          allowanceSeatMonths: string | null
        }
      }

  /**
   * Only Team seats follow membership. Read unlocked first, so a join into any other plan does
   * not queue on the subscription row, which every join and member workspace creation of the
   * organization reads: a directory import runs thousands of them at once. A plan that turns
   * Team after this read is reconciled by the next join or the seat-drift sweep.
   */
  const [planned] = await db
    .select({ plan: subscription.plan })
    .from(subscription)
    .where(
      and(
        eq(subscription.referenceId, organizationId),
        inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES),
        subscriptionId ? eq(subscription.id, subscriptionId) : undefined
      )
    )
    .orderBy(desc(subscription.periodStart), desc(subscription.id))
    .limit(1)
  if (!planned) return { changed: false, reason: 'No active subscription found' }
  if (!isTeam(planned.plan)) {
    return { changed: false, reason: 'Seat changes are only available for Team plans' }
  }

  const outcome = await db.transaction<ReconcileOutcome>(async (tx) => {
    const [orgSubscription] = await tx
      .select({ ...getTableColumns(subscription), sponsorship: subscriptionSponsorship })
      .from(subscription)
      .leftJoin(
        subscriptionSponsorship,
        eq(subscriptionSponsorship.subscriptionId, subscription.id)
      )
      .where(
        and(
          eq(subscription.referenceId, organizationId),
          inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES),
          subscriptionId ? eq(subscription.id, subscriptionId) : undefined
        )
      )
      .orderBy(desc(subscription.periodStart), desc(subscription.id))
      .for('update', { of: subscription })
      .limit(1)

    if (!orgSubscription) {
      return { kind: 'skip', reason: 'No active subscription found' }
    }
    if (!isTeam(orgSubscription.plan)) {
      return { kind: 'skip', reason: 'Seat changes are only available for Team plans' }
    }
    if (!orgSubscription.stripeSubscriptionId) {
      return { kind: 'skip', reason: 'No Stripe subscription found for this organization' }
    }

    // A live sponsorship's seats are fixed at what it was issued with: reconciling restores them
    // when they drifted (an older release, or a stale webhook) instead of following membership.
    const sponsoredSeats = sponsoredSeatCount(orgSubscription, orgSubscription.sponsorship)
    const targetSeats = sponsoredSeats ?? (await countMemberSeats(tx, organizationId))
    const currentSeats = await readCommittedSeats(
      tx,
      orgSubscription.id,
      orgSubscription.seats ?? 1
    )

    if (targetSeats === currentSeats && targetSeats === (orgSubscription.seats ?? 1)) {
      return { kind: 'noop', seats: currentSeats }
    }

    await tx
      .update(subscription)
      .set({ seats: targetSeats })
      .where(eq(subscription.id, orgSubscription.id))

    const outboxEventId = await enqueueSubscriptionSeatsSync(tx, {
      subscriptionId: orgSubscription.id,
      seats: targetSeats,
      reason,
    })

    return {
      kind: 'changed',
      previousSeats: currentSeats,
      seats: targetSeats,
      outboxEventId,
      sync: {
        id: orgSubscription.id,
        plan: orgSubscription.plan,
        status: orgSubscription.status,
        billingInterval: orgSubscription.billingInterval,
        metadata: orgSubscription.metadata,
        periodStart: orgSubscription.periodStart,
        allowancePeriodStart: orgSubscription.allowancePeriodStart,
        allowanceSeatMonths: orgSubscription.allowanceSeatMonths,
      },
    }
  })

  if (outcome.kind === 'skip') {
    return { changed: false, reason: outcome.reason }
  }
  if (outcome.kind === 'noop') {
    return { changed: false, previousSeats: outcome.seats, seats: outcome.seats }
  }

  try {
    await syncSubscriptionUsageLimits({
      id: outcome.sync.id,
      plan: outcome.sync.plan,
      referenceId: organizationId,
      status: outcome.sync.status,
      seats: outcome.seats,
      billingInterval: outcome.sync.billingInterval,
      metadata: outcome.sync.metadata,
      periodStart: outcome.sync.periodStart,
      allowancePeriodStart: outcome.sync.allowancePeriodStart,
      allowanceSeatMonths: outcome.sync.allowanceSeatMonths,
    })
  } catch (error) {
    // Seats already committed in the transaction above; a failure here must not
    // suppress the audit/analytics events below for a change that already happened.
    logger.error('Failed to sync usage limits after seat reconciliation', {
      organizationId,
      previousSeats: outcome.previousSeats,
      seats: outcome.seats,
      error,
    })
  }

  logger.info('Reconciled organization seats to member count', {
    organizationId,
    previousSeats: outcome.previousSeats,
    seats: outcome.seats,
    reason,
    outboxEventId: outcome.outboxEventId,
  })

  if (outcome.seats === outcome.previousSeats) {
    return {
      changed: false,
      previousSeats: outcome.previousSeats,
      seats: outcome.seats,
      outboxEventId: outcome.outboxEventId,
    }
  }

  const increased = outcome.seats > outcome.previousSeats
  if (actorId) {
    recordAudit({
      workspaceId: null,
      actorId,
      action: increased ? AuditAction.ORG_SEAT_PROVISIONED : AuditAction.ORG_SEAT_DEPROVISIONED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      description: `${increased ? 'Provisioned' : 'Deprovisioned'} organization seats: ${outcome.previousSeats} → ${outcome.seats}`,
      metadata: { previousSeats: outcome.previousSeats, seats: outcome.seats, reason },
    })
  }
  captureServerEvent(
    actorId ?? organizationId,
    increased ? 'seats_provisioned' : 'seats_deprovisioned',
    {
      organization_id: organizationId,
      previous_seats: outcome.previousSeats,
      seats: outcome.seats,
      reason,
    },
    { groups: { organization: organizationId } }
  )

  return {
    changed: true,
    previousSeats: outcome.previousSeats,
    seats: outcome.seats,
    outboxEventId: outcome.outboxEventId,
  }
}
