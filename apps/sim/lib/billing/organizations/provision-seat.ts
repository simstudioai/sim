import { subscription as subscriptionTable } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import { CREDIT_TIERS } from '@/lib/billing/constants'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { getHighestPriorityPersonalSubscription } from '@/lib/billing/core/plan'
import { assertNoUnresolvedEnterpriseIssuance } from '@/lib/billing/enterprise-outbox'
import { ensureOrganizationForTeamSubscriptionTx } from '@/lib/billing/organization'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import {
  buildPlanName,
  getPlanTierCredits,
  isEnterprise,
  isPro,
  isTeam,
} from '@/lib/billing/plan-helpers'
import { getPlanByName } from '@/lib/billing/plans'
import { getEffectiveOrganizationAccess } from '@/lib/billing/sponsorships/records'
import {
  hasUsableSubscriptionStatus,
  isTrialingSubscription,
} from '@/lib/billing/subscriptions/utils'
import {
  enqueueCancelAtPeriodEndSync,
  enqueueSubscriptionSeatsSync,
  isCancelAtPeriodEndSettled,
  readCommittedSeats,
  recordCancelAtPeriodEnd,
} from '@/lib/billing/webhooks/subscription-sync'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'

const logger = createLogger('ProvisionSeat')

export interface AcceptancePlanConversion {
  organizationId: string
  actorId: string
  fromPlan: string
  toPlan: string
}

export interface AcceptanceProvisioningPostCommitEffects {
  planConversions: AcceptancePlanConversion[]
  usageLimitUserIds: string[]
}

export type EnsureTeamOrganizationFailureCode = 'upgrade-required' | 'server-error'

export type EnsureTeamOrganizationResult =
  | {
      success: true
      organizationId: string
      fixedSeats: boolean
      postCommitEffects?: AcceptanceProvisioningPostCommitEffects
    }
  | { success: false; failureCode: EnsureTeamOrganizationFailureCode }

interface EnsureTeamOrganizationParams {
  billingOwnerUserId: string
  workspaceOrganizationId: string | null
  /** Transaction that also accepts the invitation and grants permissions. */
  executor: DbTransaction
  /** Workspace rows already covered by the caller's invitation/workspace locks. */
  workspaceIdsToAttach: string[]
}

/**
 * Ensure the organization an invitee is about to enter exists and is on a Team
 * plan, WITHOUT calling Stripe. Returns the organization to add the member to
 * and whether seats are fixed (Enterprise).
 *
 * Seat purchasing is intentionally decoupled from this synchronous path: after
 * the member is added, the caller reconciles the seat count and the actual
 * Stripe charge happens asynchronously via the seat-sync outbox. A failed
 * charge then blocks the org through the existing billing-blocked system rather
 * than blocking acceptance synchronously. This keeps the accept path pure-DB,
 * with no external call held under a lock.
 *
 * - Organization (Team): no-op; the org already exists on a Team plan.
 * - Organization (Enterprise): `fixedSeats: true` — the caller keeps the
 *   fixed-seat validation and seats do not auto-grow.
 * - Organization (org-scoped Pro): move the plan to the equivalent Team tier.
 * - Personal/grandfathered (Pro, or legacy personal Team): create the org,
 *   attach workspaces, and move to a Team plan.
 * - Free / no usable subscription / no eligible Team tier: `upgrade-required`.
 */
export async function ensureTeamOrganizationForAcceptance(
  params: EnsureTeamOrganizationParams
): Promise<EnsureTeamOrganizationResult> {
  const { billingOwnerUserId, workspaceOrganizationId, executor, workspaceIdsToAttach } = params

  try {
    if (workspaceOrganizationId) {
      return await ensureOrganizationOnTeamPlan(
        workspaceOrganizationId,
        billingOwnerUserId,
        executor
      )
    }
    return await convertPersonalSubscriptionToTeam(
      billingOwnerUserId,
      workspaceIdsToAttach,
      executor
    )
  } catch (error) {
    logger.error('Failed to ensure team organization for acceptance', {
      billingOwnerUserId,
      workspaceOrganizationId,
      error,
    })
    /**
     * This helper runs inside the invitation acceptance transaction and may
     * already have created an organization, re-homed a subscription, attached
     * workspaces, or queued billing reconciliation. Returning a failure value
     * would let that transaction commit those partial writes. Propagate every
     * unexpected failure so the transaction rolls back; the acceptance
     * boundary converts it to the public `server-error` result afterwards.
     */
    throw error
  }
}

async function ensureOrganizationOnTeamPlan(
  organizationId: string,
  actorId: string,
  executor: DbTransaction
): Promise<EnsureTeamOrganizationResult> {
  await acquireOrganizationMutationLock(executor, organizationId)
  const sponsorship = await getEffectiveOrganizationAccess(organizationId, executor)
  if (sponsorship.kind === 'sponsored') return { success: true, organizationId, fixedSeats: true }
  if (sponsorship.kind === 'unavailable') return { success: false, failureCode: 'upgrade-required' }
  await assertNoUnresolvedEnterpriseIssuance(executor, organizationId)

  const orgSub = await getOrganizationSubscription(organizationId, {
    onError: 'throw',
    executor,
  })
  if (!orgSub || !hasUsableSubscriptionStatus(orgSub.status)) {
    return { success: false, failureCode: 'upgrade-required' }
  }

  if (isEnterprise(orgSub.plan)) {
    return { success: true, organizationId, fixedSeats: true }
  }

  if (!isTeam(orgSub.plan)) {
    const targetPlan = mapToTeamPlanName(orgSub.plan)
    if (!targetPlan) {
      return { success: false, failureCode: 'upgrade-required' }
    }
    await activateTeamSubscription(orgSub, targetPlan, { planChanged: true }, executor)
    return {
      success: true,
      organizationId,
      fixedSeats: false,
      postCommitEffects: {
        planConversions: [{ organizationId, actorId, fromPlan: orgSub.plan, toPlan: targetPlan }],
        usageLimitUserIds: [],
      },
    }
  }

  return { success: true, organizationId, fixedSeats: false }
}

async function convertPersonalSubscriptionToTeam(
  userId: string,
  workspaceIdsToAttach: string[],
  executor: DbTransaction
): Promise<EnsureTeamOrganizationResult> {
  const personalSub = await getHighestPriorityPersonalSubscription(userId, {
    onError: 'throw',
    executor,
  })
  // A trial cannot become a seat-billed team: the team would inherit Pro's trial without its
  // capped allowance, and nothing has been paid yet.
  if (
    !personalSub ||
    !hasUsableSubscriptionStatus(personalSub.status) ||
    isTrialingSubscription(personalSub)
  ) {
    return { success: false, failureCode: 'upgrade-required' }
  }

  const alreadyTeam = isTeam(personalSub.plan)
  if (!alreadyTeam && !isPro(personalSub.plan)) {
    return { success: false, failureCode: 'upgrade-required' }
  }

  const targetPlan = mapToTeamPlanName(personalSub.plan)
  if (!targetPlan) {
    return { success: false, failureCode: 'upgrade-required' }
  }

  // Discover/reuse/create the organization and acquire its mutation lock
  // before touching the personal subscription row. Org membership paths take
  // the opposite resources in org -> subscription order while pausing a
  // member's personal Pro; updating the subscription first would create a
  // lock inversion. Everything still shares the caller's transaction, so a
  // later plan/outbox failure rolls the org and workspace work back too.
  const updated = await ensureOrganizationForTeamSubscriptionTx(executor, {
    id: personalSub.id,
    plan: targetPlan,
    referenceId: userId,
    status: personalSub.status,
    seats: personalSub.seats ?? 1,
    workspaceIdsToAttach,
  })

  // The conversion helper acquires the organization mutation lock. Re-read
  // the outbox intent while that transaction-scoped lock is still held so a
  // reused organization cannot be converted while Enterprise is unresolved.
  await assertNoUnresolvedEnterpriseIssuance(executor, updated.referenceId)

  await activateTeamSubscription(personalSub, targetPlan, { planChanged: !alreadyTeam }, executor)

  logger.info('Converted personal subscription to Team on invite acceptance', {
    userId,
    organizationId: updated.referenceId,
    plan: targetPlan,
    upgradedFromPro: !alreadyTeam,
  })

  const planConversions = alreadyTeam
    ? []
    : [
        {
          organizationId: updated.referenceId,
          actorId: userId,
          fromPlan: personalSub.plan,
          toPlan: targetPlan,
        },
      ]

  return {
    success: true,
    organizationId: updated.referenceId,
    fixedSeats: false,
    ...(planConversions.length > 0 || updated.usageLimitUserIds.length > 0
      ? {
          postCommitEffects: {
            planConversions,
            usageLimitUserIds: updated.usageLimitUserIds,
          },
        }
      : {}),
  }
}

/**
 * Activate a subscription as a Team plan in one transaction and durably enqueue
 * the Stripe reconciliation. When the plan actually changes (Pro→Team), the
 * seat-sync event is enqueued so the handler migrates the Stripe price (and
 * quantity) at processing time — guaranteeing the price change lands even if
 * the post-join seat reconcile is skipped or fails. Any scheduled cancellation
 * is cleared (DB + Stripe) so a freshly-activated Team is not left scheduled to
 * cancel, including the legacy personal-scoped Team case where the plan is
 * unchanged. The row is read under its lock, so a cancellation committed after
 * the caller's earlier read is still cleared and recorded.
 */
async function activateTeamSubscription(
  sub: { id: string },
  targetPlan: string,
  { planChanged }: { planChanged: boolean },
  tx: DbOrTx
): Promise<void> {
  const [locked] = await tx
    .select({
      cancelAtPeriodEnd: subscriptionTable.cancelAtPeriodEnd,
      seats: subscriptionTable.seats,
      stripeSubscriptionId: subscriptionTable.stripeSubscriptionId,
    })
    .from(subscriptionTable)
    .where(eq(subscriptionTable.id, sub.id))
    .for('update')
    .limit(1)

  await tx
    .update(subscriptionTable)
    .set({ plan: targetPlan, cancelAtPeriodEnd: false })
    .where(eq(subscriptionTable.id, sub.id))

  if (planChanged) {
    await enqueueSubscriptionSeatsSync(tx, {
      subscriptionId: sub.id,
      seats: await readCommittedSeats(tx, sub.id, locked?.seats ?? 1),
      reason: 'pro-to-team-conversion',
    })
  }

  if (!locked?.stripeSubscriptionId) return
  if (!(await isCancelAtPeriodEndSettled(tx, sub.id, Boolean(locked.cancelAtPeriodEnd), false))) {
    await enqueueCancelAtPeriodEndSync(tx, {
      stripeSubscriptionId: locked.stripeSubscriptionId,
      subscriptionId: sub.id,
      cancelAtPeriodEnd: false,
      reason: 'pro-to-team-conversion',
    })
  } else {
    await recordCancelAtPeriodEnd(tx, sub.id, false)
  }
}

/**
 * Map a Pro (or legacy) plan to a Team tier, choosing the smallest Team tier
 * whose credit allowance is at least the current plan's so an upgrade never
 * silently drops credits. Returns `null` when no eligible Team tier exists
 * (e.g. a Max owner when the Team Max price is unconfigured) so the caller can
 * surface `upgrade-required` instead of downgrading.
 */
function mapToTeamPlanName(plan: string): string | null {
  if (isTeam(plan)) return plan

  const credits = getPlanTierCredits(plan)
  const eligibleTiers = [...CREDIT_TIERS]
    .filter((tier) => tier.credits >= credits)
    .sort((a, b) => a.credits - b.credits)

  for (const tier of eligibleTiers) {
    const candidate = buildPlanName('team', tier.credits)
    if (getPlanByName(candidate)) {
      return candidate
    }
  }
  return null
}
