import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { organization, outboxEvent, subscription, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, eq, isNull, notInArray, sql } from 'drizzle-orm'
import type Stripe from 'stripe'
import { INVOICE_DAYS_UNTIL_DUE, MAX_CREDIT_TIER, PRO_CREDIT_TIER } from '@/lib/billing/constants'
import { assertNoUnresolvedEnterpriseIssuance } from '@/lib/billing/enterprise-outbox'
import { ENTERPRISE_MEMBER_RECONCILIATION_EVENT_TYPE } from '@/lib/billing/enterprise-outbox-events'
import {
  assertIssuanceSelection,
  assertIssuanceStillHolds,
  enqueueIssuanceSetup,
  findLocalIssuedSubscription,
  findStripeIssuedSubscription,
  type IssuanceInvitationSpec,
  IssuedSubscriptionError,
  type IssuedSubscriptionKind,
  isNonterminalSubscriptionStatus,
  issuingAdminActor,
  normalizeIssuanceSelection,
  type OwnerMembershipSnapshot,
  readOwnerMembershipSnapshot,
  resolveOwnerOrganizationTx,
  resolveOwnerStripeCustomer,
} from '@/lib/billing/issued-subscriptions'
import { buildPlanName } from '@/lib/billing/plan-helpers'
import { getPlanByName } from '@/lib/billing/plans'
import { SPONSORED_TEAM_ISSUE_EVENT_TYPE } from '@/lib/billing/sponsorships/constants'
import { insertSponsorship } from '@/lib/billing/sponsorships/records'
import {
  ensureSponsorshipCoupon,
  parseSponsorshipEnd,
  sponsorshipSubscriptionTerms,
} from '@/lib/billing/sponsorships/stripe-terms'
import {
  parseSponsoredTeamIssuePayload,
  type SponsoredTeamIssuePayload,
} from '@/lib/billing/sponsorships/team-payload'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import { activateSubscription } from '@/lib/billing/subscriptions/activation'
import {
  getOrgIncludedUsageDollars,
  hasUsableSubscriptionStatus,
  TERMINAL_SUBSCRIPTION_STATUSES,
} from '@/lib/billing/subscriptions/utils'
import { toDecimal } from '@/lib/billing/utils/decimal'
import {
  enqueueOutboxEvent,
  type OutboxHandler,
  patchOutboxEventPayload,
} from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'
import type { PersonalOrganizationAuditActor } from '@/lib/organizations/lifecycle-audit'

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

/**
 * The status of a sponsored Team's row from its issue until the issue writes Stripe's own. It is
 * not a Stripe status: the Stripe plugin binds a new Checkout to a reference's `incomplete` row, so
 * this row must never be one. It is nonterminal and unentitled, so the row holds the
 * organization's one live subscription and grants nothing until it is activated.
 */
const ISSUING_STATUS = 'issuing'

type SponsoredTeamTier = 'pro' | 'max'

/** The tier a sponsored Team plan name issues at: Max for Teams is `max`, Pro for Teams `pro`. */
export function sponsoredTeamTier(plan: 'pro_for_teams' | 'max_for_teams'): SponsoredTeamTier {
  return plan === 'max_for_teams' ? 'max' : 'pro'
}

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
  /** Owner's personal workspaces to move into the organization once the sponsorship is active. */
  workspaceIds?: string[]
  /** People to invite to the selected workspaces after they move. */
  invitations?: IssuanceInvitationSpec[]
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
  workspaceCount: number
  invitationCount: number
}

/** The monthly catalog price a sponsorship bills at, or a correctable error when it is unset. */
function requireMonthlyTeamPrice(plan: string): string {
  const priceId = getPlanByName(plan)?.priceId
  if (!priceId) {
    throw new IssuedSubscriptionError(`No Stripe price is configured for plan ${plan}`)
  }
  return priceId
}

/**
 * Starts a sponsored Pro for Teams or Max for Teams issue inside `tx`: resolves (or creates) the
 * owner's organization, checks the selection and seats, and commits the organization-referenced
 * subscription row, its sponsorship and the issue operation with the caller's transaction. The row
 * exists before Stripe holds anything because the Stripe plugin's webhooks find it by the id the
 * Stripe subscription carries: without it, they would create an unsponsored row for the owner or
 * write onto another row of the owner's customer. The operation then creates the Stripe
 * subscription and activates it, as checkout would. The admin issue and an offer's claim both
 * start here; the caller records {@link recordSponsoredTeamIssued} once `tx` commits.
 */
export async function startSponsoredTeamIssue(
  tx: DbTransaction,
  input: IssueSponsoredTeamInput & {
    membershipSnapshot: OwnerMembershipSnapshot | null
    /** Who converting the owner's personal organization is recorded as. */
    organizationActor: PersonalOrganizationAuditActor
  }
): Promise<SponsoredTeamIssueResult> {
  if (!Number.isInteger(input.seats) || input.seats < 1 || input.seats > MAX_SPONSORED_TEAM_SEATS) {
    throw new IssuedSubscriptionError(
      `Seats must be a whole number from 1 to ${MAX_SPONSORED_TEAM_SEATS}`
    )
  }
  const endsAt = parseSponsorshipEnd(input.endsAt)
  const { workspaceIds, invitationSpecs } = normalizeIssuanceSelection(input)
  const plan = buildPlanName('team', TIER_CREDITS[input.tier])
  requireMonthlyTeamPrice(plan)

  const operationId = generateId()
  const subscriptionId = generateId()

  const resolved = await resolveOwnerOrganizationTx(tx, {
    ownerUserId: input.ownerUserId,
    organizationName: input.organizationName,
    membershipSnapshot: input.membershipSnapshot,
    actor: input.organizationActor,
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
  // organization, every invitation that can still become a member, and the people the
  // selected workspaces and new invitations bring.
  await assertIssuanceSelection({
    executor: tx,
    ownerUserId: input.ownerUserId,
    organizationId: resolved.organizationId,
    workspaceIds,
    invitationEmails: invitationSpecs.map((invite) => invite.email),
    seats: {
      issued: input.seats,
      shortfallMessage: (requiredSeats) =>
        `The organization needs ${requiredSeats} seats for its members, pending invitations and the selected workspaces and invitations; sponsor at least ${requiredSeats} seats`,
    },
  })

  // An owner who already has a Stripe customer gets it on the row now, so the customer's own
  // tools (the billing portal) are refused from the issue on; the issue bills that customer.
  const [owner] = await tx
    .select({ stripeCustomerId: user.stripeCustomerId })
    .from(user)
    .where(eq(user.id, input.ownerUserId))
    .limit(1)
  await tx.insert(subscription).values({
    id: subscriptionId,
    plan,
    referenceId: resolved.organizationId,
    status: ISSUING_STATUS,
    stripeCustomerId: owner?.stripeCustomerId || null,
    seats: input.seats,
    billingInterval: 'month',
    metadata: { [SPONSORED_TEAM_ISSUED_SUBSCRIPTION.metadataKey]: operationId },
  })
  await insertSponsorship(tx, {
    subscriptionId,
    organizationId: resolved.organizationId,
    kind: 'team',
    seats: input.seats,
    endsAt,
  })

  // The cap is in place before anything can entitle the row: activation here or a Stripe
  // webhook that flips it first. It is the allowance plus prepaid credit, which cycle close
  // spends; a previous plan's higher limit must never be usable, since nothing is invoiced.
  const allowance = getOrgIncludedUsageDollars({
    plan,
    seats: input.seats,
    billingInterval: 'month',
  })
  await tx
    .update(organization)
    .set({
      orgUsageLimit: sql`${toDecimal(allowance).toString()}::numeric + ${organization.creditBalance}`,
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
    workspaceIds,
    invitations: invitationSpecs,
    requestedBy: {
      userId: input.requestedByUserId,
      name: input.requestedByName ?? 'Admin Panel',
      email: input.requestedByEmail,
    },
    stripeProgress: {},
  }
  await enqueueOutboxEvent(tx, SPONSORED_TEAM_ISSUE_EVENT_TYPE, payload, { id: operationId })

  return {
    operationId,
    organizationId: resolved.organizationId,
    subscriptionId,
    plan,
    seats: input.seats,
    endsAt: endsAt.toISOString(),
    workspaceCount: workspaceIds.length,
    invitationCount: invitationSpecs.length,
  }
}

/** Audits a sponsored Team issue once the transaction that started it has committed. */
export function recordSponsoredTeamIssued(
  input: Pick<
    IssueSponsoredTeamInput,
    'requestedByEmail' | 'requestedByUserId' | 'requestedByName'
  >,
  result: SponsoredTeamIssueResult
): void {
  recordAudit({
    actorId: input.requestedByUserId,
    actorName: input.requestedByName ?? 'Admin Panel',
    actorEmail: input.requestedByEmail === 'admin-api' ? null : input.requestedByEmail,
    action: AuditAction.SPONSORED_SUBSCRIPTION_ISSUED,
    resourceType: AuditResourceType.SUBSCRIPTION,
    resourceId: result.subscriptionId,
    description: `Admin issued a sponsored ${result.plan} subscription to organization ${result.organizationId}`,
    metadata: {
      organizationId: result.organizationId,
      operationId: result.operationId,
      plan: result.plan,
      seats: result.seats,
      endsAt: result.endsAt,
      workspaceCount: result.workspaceCount,
      invitationCount: result.invitationCount,
    },
  })
}

/**
 * Issues a sponsored Pro for Teams or Max for Teams subscription to an owner's organization,
 * creating the organization when the owner has none.
 */
export async function issueSponsoredTeam(
  input: IssueSponsoredTeamInput
): Promise<SponsoredTeamIssueResult> {
  const membershipSnapshot = await readOwnerMembershipSnapshot(input.ownerUserId)
  const result = await db.transaction((tx) =>
    startSponsoredTeamIssue(tx, {
      ...input,
      membershipSnapshot,
      organizationActor: issuingAdminActor(input),
    })
  )
  recordSponsoredTeamIssued(input, result)
  return result
}

/** The columns {@link writeStripeFields} sets, which the Stripe webhooks also write. */
const STRIPE_FIELDS = {
  status: subscription.status,
  stripeCustomerId: subscription.stripeCustomerId,
  stripeSubscriptionId: subscription.stripeSubscriptionId,
  periodStart: subscription.periodStart,
  periodEnd: subscription.periodEnd,
  cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
  cancelAt: subscription.cancelAt,
  canceledAt: subscription.canceledAt,
  endedAt: subscription.endedAt,
  seats: subscription.seats,
  billingInterval: subscription.billingInterval,
}

type ObservedStripeFields = Pick<typeof subscription.$inferSelect, keyof typeof STRIPE_FIELDS>

/** Each Stripe field still holds what was observed: equal, or both null. */
function stripeFieldsUnchanged(observed: ObservedStripeFields) {
  return Object.entries(STRIPE_FIELDS).map(([field, column]) => {
    const value = observed[field as keyof ObservedStripeFields]
    return value === null ? isNull(column) : eq(column, value)
  })
}

/**
 * Writes the Stripe fields onto the local row, as the Stripe plugin does when a checkout
 * completes, from a fresh read so a webhook that already synced newer state is not rolled back.
 * Seats come from Stripe and activation resyncs the plan from its price. A row already canceled or
 * expired is left alone, since its deletion webhook is newer than this read; returns null then.
 * The write applies only while every field it sets still holds what `observed` read before Stripe
 * was: a webhook that recorded anything in between (another status, a renewal's period, a seat
 * change) is newer than this read, so the issue retries from a fresh one instead of rolling it
 * back.
 */
async function writeStripeFields(
  subscriptionId: string,
  stripeSubscription: Stripe.Subscription,
  observed: ObservedStripeFields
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
        notInArray(subscription.status, [...TERMINAL_SUBSCRIPTION_STATUSES]),
        ...stripeFieldsUnchanged(observed)
      )
    )
    .returning()
  if (row) return row
  const [existing] = await db
    .select({ status: subscription.status })
    .from(subscription)
    .where(eq(subscription.id, subscriptionId))
    .limit(1)
  if (!existing) throw new Error('Sponsored subscription row disappeared before activation')
  if (!isNonterminalSubscriptionStatus(existing.status)) {
    return null
  }
  throw new Error('Sponsored subscription changed while its issue read Stripe; retrying')
}

/**
 * Creates the sponsored Stripe subscription, recovering one an earlier attempt already created,
 * then activates it. Every step is idempotent by operation id, so a retry after any crash
 * converges on one subscription.
 */
export const issueSponsoredTeamInStripe: OutboxHandler<unknown> = async (rawPayload, context) => {
  const payload = parseSponsoredTeamIssuePayload(rawPayload)
  if (!payload) throw new Error('Invalid sponsored Team issue payload')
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
  // An owner without a customer at issue gets one above: the row names it before Stripe can hold
  // the subscription, so the portal is refused from then on, not only once activation records it.
  await db
    .update(subscription)
    .set({ stripeCustomerId: customerId })
    .where(and(eq(subscription.id, payload.subscriptionId), isNull(subscription.stripeCustomerId)))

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

  const assertStillHolds = () =>
    assertIssuanceStillHolds({
      executor: db,
      organizationId: payload.organizationId,
      ownerUserId: payload.ownerUserId,
      seats: payload.seats,
      workspaceIds: payload.workspaceIds,
      invitationEmails: payload.invitations.map((invite) => invite.email),
    })

  if (stripeSubscription && !row.stripeSubscriptionId) {
    // An earlier attempt created the subscription but never activated it: the issue must still
    // hold before activation, as before the create. A refusal leaves the subscription for an
    // operator, as a refused create leaves the operation, and the outbox retries the check.
    try {
      await assertStillHolds()
    } catch (error) {
      logger.error('Sponsored Team issue no longer holds; its Stripe subscription awaits review', {
        operationId,
        subscriptionId: payload.subscriptionId,
        stripeSubscriptionId: stripeSubscription.id,
        error: toError(error).message,
      })
      throw error
    }
  }

  if (!stripeSubscription) {
    await assertStillHolds()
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

  const [observed] = await db
    .select(STRIPE_FIELDS)
    .from(subscription)
    .where(eq(subscription.id, payload.subscriptionId))
    .limit(1)
  if (!observed) throw new Error('Sponsored subscription row not found')
  const live = await stripe.subscriptions.retrieve(stripeSubscription.id)
  const activatedRow = await writeStripeFields(payload.subscriptionId, live, observed)
  // A retry can recover a subscription that was canceled or expired since it was created, and a
  // deletion webhook can land between the read above and the write. Either way the ended state
  // stands, and activation, workspace moves and member billing would move the owner into an
  // organization that no longer has coverage.
  if (!activatedRow || !isNonterminalSubscriptionStatus(live.status)) {
    logger.warn('Sponsored subscription ended before its issue finished; skipping activation', {
      operationId,
      subscriptionId: payload.subscriptionId,
      status: activatedRow ? live.status : 'ended locally',
    })
    return
  }
  // Not ended but not usable yet (past_due, unpaid, incomplete): retry rather than complete, or
  // the sponsorship would never be activated, moved or invited.
  if (!hasUsableSubscriptionStatus(live.status)) {
    throw new Error(`Sponsored subscription is ${live.status}; retrying activation`)
  }
  await activateSubscription({
    idempotencyKey: `${kind.idempotencyPrefix}:${operationId}:activation`,
    stripeSubscription: live,
    subscription: activatedRow,
  })

  await enqueueSponsoredTeamSetup(payload, operationId)

  logger.info('Sponsored Team subscription issued', {
    operationId,
    organizationId: payload.organizationId,
    subscriptionId: payload.subscriptionId,
    stripeSubscriptionId: live.id,
  })
}

/**
 * Schedules what Enterprise schedules when its subscription applies: the selected workspace moves
 * (one at a time, each within the seat cap), the invitations once they finish, and member billing
 * (a covered member's personal Pro stops at its period end). Runs once per operation: the parent
 * row is locked and marked in the same transaction, so a retried handler schedules nothing twice.
 */
async function enqueueSponsoredTeamSetup(
  payload: SponsoredTeamIssuePayload,
  operationId: string
): Promise<void> {
  await db.transaction(async (tx) => {
    const [parent] = await tx
      .select({ payload: outboxEvent.payload })
      .from(outboxEvent)
      .where(eq(outboxEvent.id, operationId))
      .for('update')
      .limit(1)
    if (!parent) throw new Error('Sponsored Team issue operation disappeared during setup')
    if (parseSponsoredTeamIssuePayload(parent.payload)?.setupEnqueuedAt) return

    await enqueueIssuanceSetup(tx, {
      source: 'sponsored-team',
      operationId,
      organizationId: payload.organizationId,
      ownerUserId: payload.ownerUserId,
      workspaceIds: payload.workspaceIds,
      invitations: payload.invitations,
      actor: payload.requestedBy,
    })
    await enqueueOutboxEvent(tx, ENTERPRISE_MEMBER_RECONCILIATION_EVENT_TYPE, {
      organizationId: payload.organizationId,
      provisioningOperationId: operationId,
      afterUserId: null,
    })
    await patchOutboxEventPayload(tx, operationId, { setupEnqueuedAt: new Date().toISOString() })
  })
}

/** The outbox handler that creates and activates a sponsored Team's Stripe subscription. */
export const sponsoredTeamOutboxHandlers = {
  [SPONSORED_TEAM_ISSUE_EVENT_TYPE]: issueSponsoredTeamInStripe,
}
