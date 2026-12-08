import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { member, organization, subscription, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { and, count, eq, notInArray } from 'drizzle-orm'
import type Stripe from 'stripe'
import { z } from 'zod'
import { INVOICE_DAYS_UNTIL_DUE, MAX_CREDIT_TIER, PRO_CREDIT_TIER } from '@/lib/billing/constants'
import { assertNoUnresolvedEnterpriseIssuance } from '@/lib/billing/enterprise-outbox'
import {
  ensureSponsorshipCoupon,
  findLocalIssuedSubscription,
  findStripeIssuedSubscription,
  IssuedSubscriptionError,
  type IssuedSubscriptionKind,
  isNonterminalSubscriptionStatus,
  parseSponsorshipEnd,
  readOwnerMembershipSnapshot,
  resolveOwnerOrganizationTx,
  resolveOwnerStripeCustomer,
  sponsorshipSubscriptionTerms,
} from '@/lib/billing/issued-subscriptions'
import {
  acquireOrganizationMutationLock,
  reapplyPaidOrgJoinBillingForExistingMemberTx,
} from '@/lib/billing/organizations/membership'
import { buildPlanName } from '@/lib/billing/plan-helpers'
import { getPlanByName } from '@/lib/billing/plans'
import { SPONSORED_TEAM_ISSUE_EVENT_TYPE } from '@/lib/billing/sponsorships/events'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import { activateSubscription } from '@/lib/billing/subscriptions/activation'
import {
  getOrgIncludedUsageDollars,
  hasUsableSubscriptionStatus,
  TERMINAL_SUBSCRIPTION_STATUSES,
} from '@/lib/billing/subscriptions/utils'
import { countPendingSeatInvitations } from '@/lib/billing/validation/seat-management'
import { enqueueOutboxEvent, type OutboxHandler } from '@/lib/core/outbox/service'
import { attachOwnedWorkspacesToOrganization } from '@/lib/workspaces/organization-workspaces'

const logger = createLogger('SponsoredTeamIssue')

/**
 * Stripe objects of a sponsored Team issue carry the operation id under `sponsorshipOperationId`
 * and use `sponsored-team:<operationId>:<step>` idempotency keys. Never change these values.
 */
const SPONSORED_TEAM_ISSUED_SUBSCRIPTION: IssuedSubscriptionKind = {
  metadataKey: 'sponsorshipOperationId',
  idempotencyPrefix: 'sponsored-team',
  label: 'sponsored Team',
}

/** Most seats one sponsorship may carry; a larger team is an Enterprise pilot. */
const MAX_SPONSORED_TEAM_SEATS = 500

type SponsoredTeamTier = 'pro' | 'max'

const TIER_CREDITS: Record<SponsoredTeamTier, number> = {
  pro: PRO_CREDIT_TIER.credits,
  max: MAX_CREDIT_TIER.credits,
}

export interface IssueSponsoredTeamInput {
  ownerUserId: string
  organizationName?: string
  tier: SponsoredTeamTier
  seats: number
  /** ISO timestamp the sponsorship ends at. */
  endsAt: string
  requestedByEmail: string
  requestedByUserId: string | null
  requestedByName?: string
}

export interface SponsoredTeamIssueResult {
  operationId: string
  organizationId: string
  subscriptionId: string
  plan: string
  seats: number
  endsAt: string
}

const payloadSchema = z.object({
  version: z.literal(1),
  subscriptionId: z.string().min(1),
  organizationId: z.string().min(1),
  ownerUserId: z.string().min(1),
  plan: z.string().min(1),
  seats: z.number().int().positive(),
  endsAt: z.string().min(1),
  stripeProgress: z
    .object({
      customerId: z.string().min(1).optional(),
      subscriptionId: z.string().min(1).optional(),
    })
    .default({}),
})

type SponsoredTeamIssuePayload = z.infer<typeof payloadSchema>

/** The monthly catalog price a sponsorship bills at, or a correctable error when it is unset. */
function requireMonthlyTeamPrice(plan: string): string {
  const priceId = getPlanByName(plan)?.priceId
  if (!priceId) {
    throw new IssuedSubscriptionError(`No Stripe price is configured for plan ${plan}`)
  }
  return priceId
}

/**
 * Issues a sponsored Pro for Teams or Max for Teams subscription to an owner's organization,
 * creating the organization when the owner has none. Commits the organization-referenced
 * subscription row and the issue operation together; the operation then creates the Stripe
 * subscription and activates it, as checkout would.
 */
export async function issueSponsoredTeam(
  input: IssueSponsoredTeamInput
): Promise<SponsoredTeamIssueResult> {
  if (!Number.isInteger(input.seats) || input.seats < 1 || input.seats > MAX_SPONSORED_TEAM_SEATS) {
    throw new IssuedSubscriptionError(
      `Seats must be a whole number from 1 to ${MAX_SPONSORED_TEAM_SEATS}`
    )
  }
  const endsAt = parseSponsorshipEnd(input.endsAt)
  const plan = buildPlanName('team', TIER_CREDITS[input.tier])
  requireMonthlyTeamPrice(plan)

  const membershipSnapshot = await readOwnerMembershipSnapshot(input.ownerUserId)
  const operationId = generateId()
  const subscriptionId = generateId()

  const { organizationId } = await db.transaction(async (tx) => {
    const resolved = await resolveOwnerOrganizationTx(tx, {
      ownerUserId: input.ownerUserId,
      organizationName: input.organizationName,
      membershipSnapshot,
    })
    await assertNoUnresolvedEnterpriseIssuance(tx, resolved.organizationId)

    const existing = await tx
      .select({ status: subscription.status })
      .from(subscription)
      .where(eq(subscription.referenceId, resolved.organizationId))
    if (existing.some((row) => isNonterminalSubscriptionStatus(row.status))) {
      throw new IssuedSubscriptionError('Organization already has a subscription')
    }

    // Sponsored seats never follow membership, so they must already cover everyone in the
    // organization and every invitation that can still become a member.
    const [members] = await tx
      .select({ count: count() })
      .from(member)
      .where(eq(member.organizationId, resolved.organizationId))
    const occupiedSeats =
      (members?.count ?? 0) + (await countPendingSeatInvitations(resolved.organizationId, tx))
    if (input.seats < occupiedSeats) {
      throw new IssuedSubscriptionError(
        `The organization already has ${occupiedSeats} members and pending invitations; sponsor at least ${occupiedSeats} seats`
      )
    }

    await tx.insert(subscription).values({
      id: subscriptionId,
      plan,
      referenceId: resolved.organizationId,
      status: 'incomplete',
      seats: input.seats,
      billingInterval: 'month',
      metadata: {
        sponsored: true,
        [SPONSORED_TEAM_ISSUED_SUBSCRIPTION.metadataKey]: operationId,
        sponsorshipEndsAt: endsAt.toISOString(),
      },
    })

    // The cap is in place before anything can entitle the row: activation here or a Stripe
    // webhook that flips it first. A previous plan's higher limit or a prepaid balance must
    // never be usable under a sponsorship, since nothing is billed past the allowance.
    await tx
      .update(organization)
      .set({
        orgUsageLimit: getOrgIncludedUsageDollars({
          plan,
          seats: input.seats,
          billingInterval: 'month',
        }).toString(),
        updatedAt: new Date(),
      })
      .where(eq(organization.id, resolved.organizationId))

    const payload: SponsoredTeamIssuePayload = {
      version: 1,
      subscriptionId,
      organizationId: resolved.organizationId,
      ownerUserId: input.ownerUserId,
      plan,
      seats: input.seats,
      endsAt: endsAt.toISOString(),
      stripeProgress: {},
    }
    await enqueueOutboxEvent(tx, SPONSORED_TEAM_ISSUE_EVENT_TYPE, payload, { id: operationId })
    return resolved
  })

  recordAudit({
    actorId: input.requestedByUserId,
    actorName: input.requestedByName ?? 'Admin Panel',
    actorEmail: input.requestedByEmail === 'admin-api' ? null : input.requestedByEmail,
    action: AuditAction.SPONSORED_SUBSCRIPTION_ISSUED,
    resourceType: AuditResourceType.SUBSCRIPTION,
    resourceId: subscriptionId,
    description: `Admin issued a sponsored ${plan} subscription to organization ${organizationId}`,
    metadata: {
      organizationId,
      operationId,
      plan,
      seats: input.seats,
      endsAt: endsAt.toISOString(),
    },
  })

  return {
    operationId,
    organizationId,
    subscriptionId,
    plan,
    seats: input.seats,
    endsAt: endsAt.toISOString(),
  }
}

/**
 * Writes the Stripe fields onto the local row, as the Stripe plugin does when a checkout
 * completes, from a fresh read so a webhook that already synced newer state is not rolled back.
 * Seats come from Stripe and activation resyncs the plan from its price, which also undoes what a
 * refused checkout wrote onto the row while it was still `incomplete`. A row already canceled or
 * expired is left alone, since its deletion webhook is newer than this read; returns null then.
 */
async function writeStripeFields(
  subscriptionId: string,
  stripeSubscription: Stripe.Subscription
): Promise<typeof subscription.$inferSelect | null> {
  const item = stripeSubscription.items.data[0]
  if (!item) throw new Error('Sponsored Stripe subscription has no items')
  const customerId =
    typeof stripeSubscription.customer === 'string'
      ? stripeSubscription.customer
      : stripeSubscription.customer.id
  const toDate = (seconds: number | null | undefined) => (seconds ? new Date(seconds * 1000) : null)

  const [row] = await db
    .update(subscription)
    .set({
      status: stripeSubscription.status,
      stripeCustomerId: customerId,
      stripeSubscriptionId: stripeSubscription.id,
      periodStart: toDate(item.current_period_start),
      periodEnd: toDate(item.current_period_end),
      cancelAtPeriodEnd: stripeSubscription.cancel_at_period_end,
      cancelAt: toDate(stripeSubscription.cancel_at),
      canceledAt: toDate(stripeSubscription.canceled_at),
      endedAt: toDate(stripeSubscription.ended_at),
      seats: item.quantity ?? null,
      billingInterval: item.price.recurring?.interval ?? 'month',
    })
    .where(
      and(
        eq(subscription.id, subscriptionId),
        notInArray(subscription.status, [...TERMINAL_SUBSCRIPTION_STATUSES])
      )
    )
    .returning()
  if (row) return row
  const [existing] = await db
    .select({ id: subscription.id })
    .from(subscription)
    .where(eq(subscription.id, subscriptionId))
    .limit(1)
  if (!existing) throw new Error('Sponsored subscription row disappeared before activation')
  return null
}

/**
 * Creates the sponsored Stripe subscription, recovering one an earlier attempt already created,
 * then activates it. Every step is idempotent by operation id, so a retry after any crash
 * converges on one subscription.
 */
export const issueSponsoredTeamInStripe: OutboxHandler<unknown> = async (rawPayload, context) => {
  const parsed = payloadSchema.safeParse(rawPayload)
  if (!parsed.success) throw new Error('Invalid sponsored Team issue payload')
  const payload = parsed.data
  const operationId = context.eventId
  const kind = SPONSORED_TEAM_ISSUED_SUBSCRIPTION

  const [row] = await db
    .select()
    .from(subscription)
    .where(eq(subscription.id, payload.subscriptionId))
    .limit(1)
  if (!row) throw new Error('Sponsored subscription row not found')

  const [owner] = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      stripeCustomerId: user.stripeCustomerId,
    })
    .from(user)
    .where(eq(user.id, payload.ownerUserId))
    .limit(1)
  if (!owner) throw new Error('Sponsored subscription owner not found')

  const stripe = requireStripeClient()
  const customerId = await resolveOwnerStripeCustomer({
    stripe,
    kind,
    operationId,
    checkpointedCustomerId: payload.stripeProgress.customerId ?? null,
    owner,
  })
  if (payload.stripeProgress.customerId !== customerId) {
    const stripeProgress = { ...payload.stripeProgress, customerId }
    await context.checkpointPayload({ stripeProgress })
    payload.stripeProgress = stripeProgress
  }

  // Refuses when another live subscription appeared on the organization since the issue.
  await findLocalIssuedSubscription({
    kind,
    organizationId: payload.organizationId,
    operationId,
    expectedStripeSubscriptionId: payload.stripeProgress.subscriptionId ?? null,
  })

  let stripeSubscription = await findStripeIssuedSubscription({
    stripe,
    kind,
    customerId,
    organizationId: payload.organizationId,
    operationId,
    expectedStripeSubscriptionId: payload.stripeProgress.subscriptionId ?? null,
  })

  if (!stripeSubscription) {
    const couponId = await ensureSponsorshipCoupon(stripe)
    stripeSubscription = await stripe.subscriptions.create(
      {
        customer: customerId,
        items: [{ price: requireMonthlyTeamPrice(payload.plan), quantity: payload.seats }],
        ...sponsorshipSubscriptionTerms(couponId, new Date(payload.endsAt)),
        collection_method: 'send_invoice',
        days_until_due: INVOICE_DAYS_UNTIL_DUE,
        metadata: {
          // The Stripe plugin finds the local row by this id, so it never creates a second one.
          subscriptionId: payload.subscriptionId,
          referenceId: payload.organizationId,
          organizationId: payload.organizationId,
          sponsored: 'true',
          [kind.metadataKey]: operationId,
        },
      },
      { idempotencyKey: `${kind.idempotencyPrefix}:${operationId}:subscription` }
    )
  }

  if (payload.stripeProgress.subscriptionId !== stripeSubscription.id) {
    const stripeProgress = { ...payload.stripeProgress, subscriptionId: stripeSubscription.id }
    await context.checkpointPayload({ stripeProgress })
    payload.stripeProgress = stripeProgress
  }

  const live = await stripe.subscriptions.retrieve(stripeSubscription.id)
  const activatedRow = await writeStripeFields(payload.subscriptionId, live)
  // A retry can recover a subscription that was canceled or expired since it was created, and a
  // deletion webhook can land between the read above and the write. Either way the ended state
  // stands, and activation, workspace attachment and member billing would move the owner into an
  // organization that no longer has coverage.
  if (!activatedRow || !hasUsableSubscriptionStatus(live.status)) {
    logger.warn('Sponsored subscription ended before its issue finished; skipping activation', {
      operationId,
      subscriptionId: payload.subscriptionId,
      status: activatedRow ? live.status : 'ended locally',
    })
    return
  }
  await activateSubscription({
    idempotencyKey: `${kind.idempotencyPrefix}:${operationId}:activation`,
    stripeSubscription: live,
    subscription: activatedRow,
  })

  // Self-serve Team checkout moves the owner's workspaces into the organization; without this
  // they stay personally billed while the member reconciliation below stops the owner's Pro.
  // Collaborators stay external: a sponsorship's seats are fixed, so nobody joins as a side
  // effect. Skipped if ownership moved since the issue. Idempotent: it only picks up workspaces
  // not yet in an organization.
  await attachOwnedWorkspacesToOrganization({
    ownerUserId: payload.ownerUserId,
    organizationId: payload.organizationId,
    externalMemberPolicy: 'external-all',
    includeArchived: true,
    requireCurrentOwner: true,
  })

  // Members of an existing organization joined before it was paid, so the join-time billing
  // effects (a personal Pro stops renewing while covered) are applied now. Idempotent, and
  // bounded by the seat cap, which already covers every member.
  await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, payload.organizationId)
    const members = await tx
      .select({ userId: member.userId })
      .from(member)
      .where(eq(member.organizationId, payload.organizationId))
      .orderBy(member.userId)
    for (const { userId } of members) {
      await reapplyPaidOrgJoinBillingForExistingMemberTx(tx, userId, payload.organizationId, {
        sourceOperationId: operationId,
      })
    }
  })

  logger.info('Sponsored Team subscription issued', {
    operationId,
    organizationId: payload.organizationId,
    subscriptionId: payload.subscriptionId,
    stripeSubscriptionId: live.id,
  })
}

export const sponsoredTeamOutboxHandlers = {
  [SPONSORED_TEAM_ISSUE_EVENT_TYPE]: issueSponsoredTeamInStripe,
}
