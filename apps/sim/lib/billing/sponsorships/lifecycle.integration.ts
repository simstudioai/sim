/**
 * A sponsorship's lifecycle after it is issued, against real PostgreSQL, with Stripe replaced by an
 * in-memory fake that models subscription schedules the way test-mode Stripe behaved on
 * December 8, 2026.
 *
 * Failure modes covered:
 * - an extension leaves Stripe ending on the old date, accepts a date in the past or under a day
 *   away, or applies to a sponsorship an admin already ended;
 * - a continuation charges before the end date, at a price, seat count or card other than the
 *   ones the owner saw, or leaves `cancel_at` in place so the subscription ends anyway;
 * - an owner continues on a card setup that belongs to another organization, or that is not
 *   finished, or confirms twice and gets two continuations;
 * - a member who is not the owner, or the owner of an Enterprise pilot, chooses how it ends;
 * - extending while continuing leaves the first charge on the old date;
 * - withdrawing leaves the paid phase scheduled, or the subscription without its end date;
 * - an owner withdraws a conversion an admin made;
 * - an Enterprise conversion bills at a price other than the contract's, or by card;
 * - a change committed while a sync is writing Stripe is lost;
 * - the paid phase starting leaves the row sponsored (no overage, fixed seats, locked limit), or
 *   a sponsorship webhook clears `sponsored` before the paid phase started;
 * - the last sponsored period, closed after the paid phase started, invoices usage the
 *   sponsorship covered or overwrites the limit the owner set for the paid period;
 * - ending now leaves the subscription running in Stripe, or lets later changes resume it;
 * - a cancel, restore, or period-end cancel (self-serve, admin dashboard, admin API, or the
 *   outbox sync) rewrites the sponsorship's end date;
 * - the owner's billing portal opens on a customer that holds a sponsorship, including one Stripe
 *   holds before its issue recorded it.
 */
import { db } from '@sim/db'
import {
  auditLog,
  member,
  organization,
  outboxEvent,
  project,
  subscription,
  subscriptionSponsorship,
  usageLog,
  user,
  userStats,
  workspace,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, getTableColumns, gte, inArray, or, sql } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { restoreEnvironment } = vi.hoisted(() => {
  const fixture: Record<string, string> = {
    STRIPE_PRICE_TEAM_25_MO: 'price_team_pro_tier_month',
    STRIPE_PRICE_TEAM_100_MO: 'price_team_max_tier_month',
    ADMIN_API_KEY: 'sponsorship-lifecycle-admin-key',
  }
  const previous = Object.fromEntries(Object.keys(fixture).map((key) => [key, process.env[key]]))
  Object.assign(process.env, fixture)
  return {
    restoreEnvironment() {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    },
  }
})

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/billing/stripe-client', async () => {
  const { stripeBillingFake } = await import('@sim/testing/mocks/stripe-billing.mock')
  return { requireStripeClient: () => stripeBillingFake, getStripeClient: () => stripeBillingFake }
})
vi.mock('@/lib/core/config/env-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/env-flags')>()),
  isBillingEnabled: true,
}))

import { createDeferred } from '@sim/testing/helpers/deferred'
import { createRouteContext } from '@sim/testing/helpers/http'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { stripeBillingFake as stripeFake } from '@sim/testing/mocks/stripe-billing.mock'
import { APIError } from 'better-auth/api'
import { NextRequest } from 'next/server'
import type Stripe from 'stripe'
import { grantDashboardOrganizationBalance } from '@/lib/admin/dashboard'
import { requestDashboardSubscriptionCancellation } from '@/lib/admin/subscription-lifecycle'
import { SPONSORSHIP_SETUP_RETURN_PARAM } from '@/lib/api/contracts/sponsorship'
import {
  continueSponsorship,
  getOrganizationSponsorship,
  startSponsorshipContinuation,
  withdrawSponsorshipContinuationUseCase,
} from '@/lib/billing/application/organization-billing/sponsorship'
import { authorizeSubscriptionReference } from '@/lib/billing/authorization'
import { calculateSubscriptionOverage } from '@/lib/billing/core/billing'
import { updateOrganizationUsageLimit } from '@/lib/billing/core/organization'
import { closeElapsedBillingPeriod } from '@/lib/billing/cycle-close'
import { reconcileOrganizationSeats } from '@/lib/billing/organizations/seats'
import { getPlanWeeklyRefreshDollars } from '@/lib/billing/plan-helpers'
import {
  SPONSORSHIP_END_EVENT_TYPE,
  SPONSORSHIP_SYNC_EVENT_TYPE,
} from '@/lib/billing/sponsorships/constants'
import {
  cancelEndedSponsorshipInStripe,
  convertSponsorship,
  endSponsorship,
  extendSponsorship,
  handleSponsorshipContinuationStarted,
  type SponsorshipAdminActor,
  SponsorshipLifecycleError,
  syncSponsorshipInStripe,
} from '@/lib/billing/sponsorships/lifecycle'
import { selectLiveSponsorship, selectSponsorship } from '@/lib/billing/sponsorships/records'
import {
  issueSponsoredTeam,
  issueSponsoredTeamInStripe,
} from '@/lib/billing/sponsorships/team-issue'
import { withSponsorshipStripeLease } from '@/lib/billing/stripe-lease'
import { billingPolicy } from '@/lib/billing/subscriptions/policy'
import { getOrgIncludedUsageDollars } from '@/lib/billing/subscriptions/utils'
import { OUTBOX_EVENT_TYPES } from '@/lib/billing/webhooks/outbox-events'
import { billingOutboxHandlers } from '@/lib/billing/webhooks/outbox-handlers'
import { handleSubscriptionDeleted } from '@/lib/billing/webhooks/subscription'
import { handleStripeSubscriptionChange } from '@/lib/billing/webhooks/subscription-events'
import { enqueueCancelAtPeriodEndSync } from '@/lib/billing/webhooks/subscription-sync'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { WORKSPACE_MODE } from '@/lib/workspaces/policy'
import { POST as billingPortalRoute } from '@/app/api/billing/portal/route'
import { POST as extendRoute } from '@/app/api/v1/admin/dashboard/sponsored-organizations/[organizationId]/extend/route'
import { DELETE as cancelSubscriptionRoute } from '@/app/api/v1/admin/subscriptions/[id]/route'

const DAY_MS = 86_400_000
const testStartedAt = new Date()
const userIds: string[] = []
const organizationIds: string[] = []
const workspaceIds: string[] = []
const projectIds: string[] = []
const admin: SponsorshipAdminActor = { id: null, name: 'Admin API', email: null }

async function createUser(): Promise<string> {
  const id = `lifecycle-${generateId()}`
  const now = new Date()
  await db.insert(user).values({
    id,
    name: 'Lifecycle Test',
    email: `${id}@sponsorship-lifecycle.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(userStats).values({ id: generateId(), userId: id })
  userIds.push(id)
  return id
}

/** A date `ms` from now on a whole second, as Stripe and the sponsorship table keep dates. */
function fromNow(ms: number): Date {
  return new Date(Math.floor((Date.now() + ms) / 1000) * 1000)
}

function inDays(days: number): string {
  return fromNow(days * DAY_MS).toISOString()
}

function toSeconds(iso: string): number {
  return Math.floor(new Date(iso).getTime() / 1000)
}

/** A sponsored Team, issued and active in Stripe, as the issue operation leaves it. */
async function activeSponsoredTeam(seats = 3, endsInDays = 30) {
  const ownerId = await createUser()
  // Below the use case and its `sponsored-subscriptions` flag gate, which this suite never turns on.
  const issued = await issueSponsoredTeam({
    ownerUserId: ownerId,
    organizationName: 'Lifecycle Team',
    tier: 'pro',
    seats,
    endsAt: inDays(endsInDays),
    requestedByEmail: 'admin-api',
    requestedByUserId: null,
  })
  organizationIds.push(issued.organizationId)
  await runIssueOperation(issued.operationId)
  const row = await readRow(issued.subscriptionId)
  if (!row.stripeSubscriptionId) throw new Error('issue did not bind a Stripe subscription')
  return { ownerId, ...issued, stripeSubscriptionId: row.stripeSubscriptionId }
}

/** Runs a sponsored Team's issue operation as the outbox worker would, checkpointing its event. */
async function runIssueOperation(operationId: string) {
  const [event] = await db.select().from(outboxEvent).where(eq(outboxEvent.id, operationId))
  if (!event) throw new Error('issue operation not enqueued')
  let payload = event.payload as Record<string, unknown>
  await issueSponsoredTeamInStripe(payload, {
    eventId: event.id,
    eventType: event.eventType,
    attempts: 0,
    maxAttempts: 10,
    signal: new AbortController().signal,
    checkpointPayload: async (patch) => {
      payload = { ...payload, ...patch }
      await db.update(outboxEvent).set({ payload }).where(eq(outboxEvent.id, event.id))
    },
  })
}

async function readRow(id: string) {
  const [row] = await db
    .select({ ...getTableColumns(subscription), sponsorship: subscriptionSponsorship })
    .from(subscription)
    .leftJoin(subscriptionSponsorship, eq(subscriptionSponsorship.subscriptionId, subscription.id))
    .where(eq(subscription.id, id))
  if (!row) throw new Error('subscription row missing')
  return row
}

async function readSponsorship(subscriptionId: string) {
  const sponsorship = await selectSponsorship(db, subscriptionId)
  if (!sponsorship) throw new Error('sponsorship missing')
  return sponsorship
}

/** The sponsorship's lifecycle, with its dates as the ISO strings the API returns. */
async function readLifecycle(subscriptionId: string) {
  const sponsorship = await readSponsorship(subscriptionId)
  return {
    ...sponsorship,
    endsAt: sponsorship.endsAt.toISOString(),
    originalEndsAt: sponsorship.originalEndsAt.toISOString(),
  }
}

/** Whether the subscription is still sponsored: its sponsorship's paid phase has not started. */
async function isSponsored(subscriptionId: string): Promise<boolean> {
  return billingPolicy(null, await selectSponsorship(db, subscriptionId)).sponsorship !== null
}

function stripeSubscription(id: string) {
  const found = stripeFake.state.subscriptions.find((sub) => sub.id === id)
  if (!found) throw new Error(`fake has no ${id}`)
  return found
}

function stripeSchedule(subscriptionId: string) {
  return stripeFake.state.schedules.find((schedule) => schedule.subscription === subscriptionId)
}

/** Runs the pending sync for a subscription as the outbox worker would. */
async function runSync(subscriptionId: string) {
  return syncSponsorshipInStripe(
    { subscriptionId },
    {
      eventId: `sync-${generateId()}`,
      eventType: SPONSORSHIP_SYNC_EVENT_TYPE,
      attempts: 0,
      maxAttempts: 10,
      signal: new AbortController().signal,
      checkpointPayload: async () => {},
    }
  )
}

/** The pending end event for a subscription, as an outbox worker would claim it. */
async function pendingEnd(subscriptionId: string) {
  const [event] = await db
    .select({ id: outboxEvent.id, payload: outboxEvent.payload })
    .from(outboxEvent)
    .where(
      sql`${outboxEvent.eventType} = ${SPONSORSHIP_END_EVENT_TYPE} and ${outboxEvent.status} = 'pending' and ${outboxEvent.payload} ->> 'subscriptionId' = ${subscriptionId}`
    )
    .limit(1)
  return event ?? null
}

/** Runs the pending end event for a subscription as the outbox worker would. */
async function runEnd(subscriptionId: string) {
  const event = await pendingEnd(subscriptionId)
  if (!event) throw new Error('no pending sponsorship end')
  return cancelEndedSponsorshipInStripe(event.payload, {
    eventId: event.id,
    eventType: SPONSORSHIP_END_EVENT_TYPE,
    attempts: 0,
    maxAttempts: 10,
    signal: new AbortController().signal,
    checkpointPayload: async () => {},
  })
}

function asOwner(userId: string) {
  return { kind: 'session', userId, sessionId: `session-${userId}` } as const
}

/** The owner goes through Stripe's setup page and returns with a saved card. */
async function ownerSavesCard(ownerId: string, organizationId: string, last4 = '4242') {
  const { url } = await startSponsorshipContinuation.execute({
    principal: asOwner(ownerId),
    input: { organizationId, returnUrl: `${getBaseUrl()}/workspace/ws/settings/billing` },
  })
  const session = stripeFake.state.sessions.find((candidate) => url.endsWith(candidate.id))
  if (!session) throw new Error('setup session not created')
  session.status = 'complete'
  session.setup_intent = {
    id: `seti_${session.id}`,
    status: 'succeeded',
    payment_method: {
      id: `pm_${session.id}`,
      type: 'card',
      card: { brand: 'visa', last4 },
    },
  }
  return session
}

async function continueOnCard(ownerId: string, organizationId: string) {
  const session = await ownerSavesCard(ownerId, organizationId)
  const view = await continueSponsorship.execute({
    principal: asOwner(ownerId),
    input: { organizationId, setupSessionId: session.id },
  })
  return { session, view }
}

/**
 * Moves the fake into the schedule's paid phase as Stripe does at the end date, and returns the
 * `customer.subscription.updated` event Stripe sends for it.
 */
function startPaidPhase(stripeSubscriptionId: string): Stripe.Event {
  const sub = stripeSubscription(stripeSubscriptionId)
  const schedule = stripeSchedule(stripeSubscriptionId)
  const paid = schedule?.phases[1]
  if (!schedule || !paid) throw new Error('no paid phase scheduled')
  sub.items.data[0].price.id = paid.items[0].price
  sub.items.data[0].quantity = paid.items[0].quantity
  sub.discounts = []
  sub.metadata = Object.fromEntries(
    Object.entries({ ...sub.metadata, ...(paid.metadata ?? {}) }).filter(
      ([, value]) => value !== ''
    )
  )
  sub.collection_method = paid.collection_method ?? sub.collection_method
  sub.default_payment_method = paid.default_payment_method ?? null
  sub.cancel_at = null
  // The paid phase opens a new billing period at its start.
  sub.items.data[0].current_period_start = paid.start_date
  sub.items.data[0].current_period_end = paid.start_date + 30 * 86_400
  return subscriptionUpdated(stripeSubscriptionId)
}

/**
 * Runs the outbox sync for a period-end cancel committed through the ordinary path (an admin
 * request, or a member-billing change), with its value recorded on the event.
 */
async function syncPeriodEndCancel(team: { stripeSubscriptionId: string; subscriptionId: string }) {
  const payload = {
    stripeSubscriptionId: team.stripeSubscriptionId,
    subscriptionId: team.subscriptionId,
    cancelAtPeriodEnd: true,
  }
  const eventId = await db.transaction((tx) =>
    enqueueCancelAtPeriodEndSync(tx, { ...payload, reason: 'sponsorship-lifecycle-test' })
  )
  await billingOutboxHandlers[OUTBOX_EVENT_TYPES.STRIPE_SYNC_CANCEL_AT_PERIOD_END](payload, {
    eventId,
    eventType: OUTBOX_EVENT_TYPES.STRIPE_SYNC_CANCEL_AT_PERIOD_END,
    attempts: 0,
    maxAttempts: 10,
    signal: new AbortController().signal,
    checkpointPayload: async () => {},
  })
}

/** The `customer.subscription.updated` Stripe sends; the handler re-reads the subscription itself. */
function subscriptionUpdated(stripeSubscriptionId: string): Stripe.Event {
  const object = { id: stripeSubscriptionId } as Stripe.Subscription
  return {
    id: `evt_${generateId()}`,
    type: 'customer.subscription.updated' as const,
    data: { object },
  } as Stripe.CustomerSubscriptionUpdatedEvent
}

function adminRequest(path: string, method: string, body?: unknown) {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-admin-key': 'sponsorship-lifecycle-admin-key',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function addAdminMember(organizationId: string) {
  const adminUserId = await createUser()
  await db.insert(member).values({
    id: generateId(),
    userId: adminUserId,
    organizationId,
    role: 'admin',
    createdAt: new Date(),
  })
  return adminUserId
}

/** Turns an issued Team row and its sponsorship into the shape a sponsored Enterprise pilot has. */
async function makeEnterprisePilot(subscriptionId: string) {
  const row = await readRow(subscriptionId)
  await db
    .update(subscription)
    .set({
      plan: 'enterprise',
      metadata: {
        ...(row.metadata as Record<string, unknown>),
        plan: 'enterprise',
        referenceId: row.referenceId,
        invoiceAmountCents: '100000',
        seats: '5',
        reportingPeriodInterval: 'month',
      },
    })
    .where(eq(subscription.id, subscriptionId))
  await db
    .update(subscriptionSponsorship)
    .set({ kind: 'enterprise', seats: 5 })
    .where(eq(subscriptionSponsorship.subscriptionId, subscriptionId))
}

beforeEach(() => {
  stripeFake.reset()
})

afterAll(async () => {
  try {
    if (workspaceIds.length > 0) {
      await db.delete(workspace).where(inArray(workspace.id, workspaceIds))
    }
    if (projectIds.length > 0) {
      await db.delete(project).where(inArray(project.id, projectIds))
    }
    if (organizationIds.length > 0) {
      await db.delete(subscription).where(inArray(subscription.referenceId, organizationIds))
      await db.delete(usageLog).where(inArray(usageLog.billingEntityId, organizationIds))
      await db.delete(organization).where(inArray(organization.id, organizationIds))
    }
    await db.delete(outboxEvent).where(gte(outboxEvent.createdAt, testStartedAt))
    // Audit rows this suite's issues, credits and lifecycle changes wrote, by the organizations
    // and users they name as resource, actor or organization.
    const auditedIds = [...organizationIds, ...userIds]
    if (auditedIds.length > 0) {
      await db
        .delete(auditLog)
        .where(
          or(
            inArray(auditLog.resourceId, auditedIds),
            userIds.length > 0 ? inArray(auditLog.actorId, userIds) : undefined,
            organizationIds.length > 0
              ? inArray(sql`${auditLog.metadata} ->> 'organizationId'`, organizationIds)
              : undefined
          )
        )
    }
    if (userIds.length > 0) {
      await db.delete(subscription).where(inArray(subscription.referenceId, userIds))
      await db.delete(user).where(inArray(user.id, userIds))
    }
  } finally {
    restoreEnvironment()
  }
})

describe('extending a sponsorship', () => {
  it('refuses an extension that would run the sponsorship past two years from its start', async () => {
    const team = await activeSponsoredTeam()
    await db
      .update(subscriptionSponsorship)
      .set({ createdAt: new Date(Date.now() - 700 * DAY_MS) })
      .where(eq(subscriptionSponsorship.subscriptionId, team.subscriptionId))

    await expect(
      extendSponsorship({ organizationId: team.organizationId, endsAt: inDays(60), actor: admin })
    ).rejects.toMatchObject({
      code: 'validation',
      message: 'Sponsorship cannot run more than two years',
    })
  })

  it('moves the Stripe end date and records the change as applied', async () => {
    const team = await activeSponsoredTeam()
    const endsAt = inDays(75)
    const result = await extendSponsorship({
      organizationId: team.organizationId,
      endsAt,
      actor: admin,
    })

    expect(result.endsAt).toBe(new Date(endsAt).toISOString())
    const before = await readLifecycle(team.subscriptionId)
    expect(before.revision).toBe(1)
    expect(before.appliedRevision).toBe(0)

    await runSync(team.subscriptionId)

    const sub = stripeSubscription(team.stripeSubscriptionId)
    expect(sub.cancel_at).toBe(toSeconds(endsAt))
    expect(sub.metadata.sponsorshipEndsAt).toBe(new Date(endsAt).toISOString())
    expect(stripeSchedule(team.stripeSubscriptionId)).toBeUndefined()
    const after = await readLifecycle(team.subscriptionId)
    expect(after).toMatchObject({ revision: 1, appliedRevision: 1, endsAt: result.endsAt })
    expect(after.originalEndsAt).toBe(team.endsAt)
  })

  it('shortens the sponsorship down to one day from now, and no further', async () => {
    const team = await activeSponsoredTeam()
    await expect(
      extendSponsorship({ organizationId: team.organizationId, endsAt: inDays(0.5), actor: admin })
    ).rejects.toMatchObject({ code: 'validation' })
    await expect(
      extendSponsorship({ organizationId: team.organizationId, endsAt: inDays(-3), actor: admin })
    ).rejects.toBeInstanceOf(SponsorshipLifecycleError)

    const endsAt = inDays(2)
    await extendSponsorship({ organizationId: team.organizationId, endsAt, actor: admin })
    await runSync(team.subscriptionId)
    expect(stripeSubscription(team.stripeSubscriptionId).cancel_at).toBe(toSeconds(endsAt))
  })

  it('is refused once the sponsorship was ended', async () => {
    const team = await activeSponsoredTeam()
    await endSponsorship({ organizationId: team.organizationId, actor: admin })
    await expect(
      extendSponsorship({ organizationId: team.organizationId, endsAt: inDays(90), actor: admin })
    ).rejects.toMatchObject({ code: 'conflict' })
  })

  it('answers the admin API with the mapped status', async () => {
    const team = await activeSponsoredTeam()
    const path = `/api/v1/admin/dashboard/sponsored-organizations/${team.organizationId}/extend`
    const params = { params: Promise.resolve({ organizationId: team.organizationId }) }

    const ok = await extendRoute(adminRequest(path, 'POST', { endsAt: inDays(45) }), params)
    expect(ok.status).toBe(200)
    const tooSoon = await extendRoute(adminRequest(path, 'POST', { endsAt: inDays(0.1) }), params)
    expect(tooSoon.status).toBe(400)
    const missing = await extendRoute(
      adminRequest('/api/v1/admin/dashboard/sponsored-organizations/none/extend', 'POST', {
        endsAt: inDays(45),
      }),
      { params: Promise.resolve({ organizationId: `missing-${generateId()}` }) }
    )
    expect(missing.status).toBe(404)
  })
})

describe('an owner continuing on paid', () => {
  it('schedules the catalog price on the saved card from the end date, charging nothing now', async () => {
    const team = await activeSponsoredTeam(4)
    const { session, view } = await continueOnCard(team.ownerId, team.organizationId)

    expect(view.sponsorship).toMatchObject({
      kind: 'team',
      seats: 4,
      canManage: true,
      continuation: { source: 'owner', cardLabel: 'Visa •••• 4242' },
    })
    expect(JSON.stringify(view)).not.toContain(`pm_${session.id}`)
    expect(stripeFake.checkout.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'setup',
        customer: (await readRow(team.subscriptionId)).stripeCustomerId,
        success_url: expect.stringContaining('sponsorship_setup={CHECKOUT_SESSION_ID}'),
      })
    )

    await runSync(team.subscriptionId)

    const schedule = stripeSchedule(team.stripeSubscriptionId)
    expect(schedule?.end_behavior).toBe('release')
    expect(schedule?.phases).toHaveLength(2)
    const [sponsored, paid] = schedule?.phases ?? []
    expect(sponsored).toMatchObject({
      end_date: toSeconds(team.endsAt),
      discounts: [{ coupon: 'sim_sponsorship_100' }],
      items: [{ price: 'price_team_pro_tier_month', quantity: 4 }],
    })
    expect(paid).toMatchObject({
      start_date: toSeconds(team.endsAt),
      items: [{ price: 'price_team_pro_tier_month', quantity: 4 }],
      discounts: [],
      billing_cycle_anchor: 'phase_start',
      collection_method: 'charge_automatically',
      default_payment_method: `pm_${session.id}`,
      metadata: { sponsored: '', sponsorshipEndsAt: '', continuedFromSponsorshipAt: team.endsAt },
    })
    // The subscription no longer ends; the schedule carries it into the paid phase.
    expect(stripeSubscription(team.stripeSubscriptionId).cancel_at).toBeNull()
    expect(await isSponsored(team.subscriptionId)).toBe(true)
  })

  it('returns the same continuation when the owner confirms the same card twice', async () => {
    const team = await activeSponsoredTeam()
    const { session } = await continueOnCard(team.ownerId, team.organizationId)
    const revision = (await readLifecycle(team.subscriptionId)).revision

    const again = await continueSponsorship.execute({
      principal: asOwner(team.ownerId),
      input: { organizationId: team.organizationId, setupSessionId: session.id },
    })
    expect(again.sponsorship?.continuation?.source).toBe('owner')
    expect((await readLifecycle(team.subscriptionId)).revision).toBe(revision)
  })

  it('refuses a second, different card while the first continuation stands', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await expect(
      startSponsorshipContinuation.execute({
        principal: asOwner(team.ownerId),
        input: {
          organizationId: team.organizationId,
          returnUrl: `${getBaseUrl()}/workspace/ws/settings/billing`,
        },
      })
    ).rejects.toMatchObject({ code: 'conflict' })
  })

  it("refuses a setup that saved a card for another organization's sponsorship", async () => {
    const team = await activeSponsoredTeam()
    const other = await activeSponsoredTeam()
    const foreign = await ownerSavesCard(other.ownerId, other.organizationId)
    await expect(
      continueSponsorship.execute({
        principal: asOwner(team.ownerId),
        input: { organizationId: team.organizationId, setupSessionId: foreign.id },
      })
    ).rejects.toMatchObject({ code: 'validation' })
    expect((await readLifecycle(team.subscriptionId)).continuation).toBeNull()
  })

  it('refuses a setup the owner did not finish', async () => {
    const team = await activeSponsoredTeam()
    const session = await ownerSavesCard(team.ownerId, team.organizationId)
    session.status = 'open'
    session.setup_intent = null
    await expect(
      continueSponsorship.execute({
        principal: asOwner(team.ownerId),
        input: { organizationId: team.organizationId, setupSessionId: session.id },
      })
    ).rejects.toMatchObject({ code: 'validation' })
  })

  it('is refused to an organization admin who is not the owner', async () => {
    const team = await activeSponsoredTeam()
    const adminUserId = await addAdminMember(team.organizationId)
    const view = await getOrganizationSponsorship.execute({
      principal: asOwner(adminUserId),
      input: { organizationId: team.organizationId },
    })
    expect(view.sponsorship?.canManage).toBe(false)
    await expect(
      startSponsorshipContinuation.execute({
        principal: asOwner(adminUserId),
        input: {
          organizationId: team.organizationId,
          returnUrl: `${getBaseUrl()}/workspace/ws/settings/billing`,
        },
      })
    ).rejects.toBeInstanceOf(OrchestrationError)
    expect(stripeFake.checkout.sessions.create).not.toHaveBeenCalled()
  })

  it('is refused for an Enterprise pilot, which continues through its account team', async () => {
    const team = await activeSponsoredTeam()
    await makeEnterprisePilot(team.subscriptionId)
    const view = await getOrganizationSponsorship.execute({
      principal: asOwner(team.ownerId),
      input: { organizationId: team.organizationId },
    })
    expect(view.sponsorship).toMatchObject({ kind: 'enterprise', canManage: false, seats: 5 })
    await expect(
      startSponsorshipContinuation.execute({
        principal: asOwner(team.ownerId),
        input: {
          organizationId: team.organizationId,
          returnUrl: `${getBaseUrl()}/workspace/ws/settings/billing`,
        },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('is refused within the last hour, when Stripe may already be ending the sponsorship', async () => {
    const team = await activeSponsoredTeam()
    const soon = fromNow(30 * 60 * 1000)
    await db
      .update(subscriptionSponsorship)
      .set({ endsAt: soon })
      .where(eq(subscriptionSponsorship.subscriptionId, team.subscriptionId))
    await expect(
      startSponsorshipContinuation.execute({
        principal: asOwner(team.ownerId),
        input: {
          organizationId: team.organizationId,
          returnUrl: `${getBaseUrl()}/workspace/ws/settings/billing`,
        },
      })
    ).rejects.toMatchObject({ code: 'conflict' })
  })

  it('returns to a URL with a fragment with the setup marker in its query', async () => {
    const team = await activeSponsoredTeam()
    await startSponsorshipContinuation.execute({
      principal: asOwner(team.ownerId),
      input: {
        organizationId: team.organizationId,
        returnUrl: `${getBaseUrl()}/workspace/w/settings/billing?tab=plan#sponsorship`,
      },
    })

    const [params] = stripeFake.checkout.sessions.create.mock.calls.at(-1) ?? []
    expect((params as { success_url?: string } | undefined)?.success_url).toBe(
      `${getBaseUrl()}/workspace/w/settings/billing?tab=plan&${SPONSORSHIP_SETUP_RETURN_PARAM}={CHECKOUT_SESSION_ID}`
    )
  })

  it('refuses a return URL on another site', async () => {
    const team = await activeSponsoredTeam()
    await expect(
      startSponsorshipContinuation.execute({
        principal: asOwner(team.ownerId),
        input: { organizationId: team.organizationId, returnUrl: 'https://evil.test/billing' },
      })
    ).rejects.toMatchObject({ code: 'validation' })
  })
})

describe('extending while continuing', () => {
  it('moves the first charge with the end date', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)

    const endsAt = inDays(60)
    await extendSponsorship({ organizationId: team.organizationId, endsAt, actor: admin })
    await runSync(team.subscriptionId)

    const schedules = stripeFake.state.schedules.filter(
      (schedule) => schedule.subscription === team.stripeSubscriptionId
    )
    expect(schedules).toHaveLength(1)
    const [sponsored, paid] = schedules[0].phases
    expect(sponsored.end_date).toBe(toSeconds(endsAt))
    expect(paid.start_date).toBe(toSeconds(endsAt))
    expect(paid.metadata?.continuedFromSponsorshipAt).toBe(new Date(endsAt).toISOString())
  })
})

describe('withdrawing a continuation', () => {
  it('returns the subscription to ending on its end date, with no paid phase', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)

    const view = await withdrawSponsorshipContinuationUseCase.execute({
      principal: asOwner(team.ownerId),
      input: { organizationId: team.organizationId },
    })
    expect(view.sponsorship?.continuation).toBeNull()
    await runSync(team.subscriptionId)

    const sub = stripeSubscription(team.stripeSubscriptionId)
    expect(sub.schedule).toBeNull()
    expect(sub.cancel_at).toBe(toSeconds(team.endsAt))
    const schedule = stripeSchedule(team.stripeSubscriptionId)
    expect(schedule?.status).toBe('released')
    expect(schedule?.phases).toHaveLength(1)
    expect(schedule?.end_behavior).toBe('cancel')
    expect(stripeFake.subscriptionSchedules.release).toHaveBeenCalledWith(schedule?.id, {
      preserve_cancel_date: true,
    })
  })

  it('puts the end date back when releasing the schedule drops it anyway', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    await withdrawSponsorshipContinuationUseCase.execute({
      principal: asOwner(team.ownerId),
      input: { organizationId: team.organizationId },
    })
    const original = stripeFake.subscriptionSchedules.release.getMockImplementation()
    if (!original) throw new Error('fake has no schedule release implementation')
    stripeFake.subscriptionSchedules.release.mockImplementationOnce(async (id: string) => {
      const released = await original(id)
      stripeSubscription(team.stripeSubscriptionId).cancel_at = null
      return released
    })

    await runSync(team.subscriptionId)

    expect(stripeSubscription(team.stripeSubscriptionId).cancel_at).toBe(toSeconds(team.endsAt))
    const lifecycle = await readLifecycle(team.subscriptionId)
    expect(lifecycle.appliedRevision).toBe(lifecycle.revision)
  })

  it('withdraws a continuation that never reached Stripe without touching Stripe', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await withdrawSponsorshipContinuationUseCase.execute({
      principal: asOwner(team.ownerId),
      input: { organizationId: team.organizationId },
    })
    await runSync(team.subscriptionId)
    expect(stripeFake.subscriptionSchedules.create).not.toHaveBeenCalled()
    expect(stripeSubscription(team.stripeSubscriptionId).cancel_at).toBe(toSeconds(team.endsAt))
  })
})

describe('converting a sponsorship', () => {
  it("makes a Team continuation the admin's, which the owner can no longer withdraw", async () => {
    const team = await activeSponsoredTeam()
    await expect(
      convertSponsorship({ organizationId: team.organizationId, actor: admin })
    ).rejects.toMatchObject({ code: 'conflict' })

    await continueOnCard(team.ownerId, team.organizationId)
    const converted = await convertSponsorship({
      organizationId: team.organizationId,
      actor: admin,
    })
    expect(converted.continuation?.source).toBe('admin')
    await expect(
      withdrawSponsorshipContinuationUseCase.execute({
        principal: asOwner(team.ownerId),
        input: { organizationId: team.organizationId },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('continues an Enterprise pilot at the contract price, invoiced', async () => {
    const team = await activeSponsoredTeam()
    await makeEnterprisePilot(team.subscriptionId)
    await expect(
      convertSponsorship({ organizationId: team.organizationId, actor: admin })
    ).rejects.toMatchObject({ code: 'validation' })

    const terms = { invoiceAmountUsd: 2500, billingInterval: 'month' as const }
    const first = await convertSponsorship({
      organizationId: team.organizationId,
      enterprise: terms,
      actor: admin,
    })
    expect(first.continuation?.contract).toEqual({
      invoiceAmountCents: 250_000,
      billingInterval: 'month',
    })
    await runSync(team.subscriptionId)

    expect(stripeFake.prices.create).toHaveBeenCalledWith(
      expect.objectContaining({ product: 'prod_sponsored', unit_amount: 250_000 }),
      expect.objectContaining({ idempotencyKey: expect.stringContaining(team.subscriptionId) })
    )
    const paid = stripeSchedule(team.stripeSubscriptionId)?.phases[1]
    expect(paid).toMatchObject({
      items: [{ price: stripeFake.state.prices[0]?.id, quantity: 1 }],
      collection_method: 'send_invoice',
      metadata: expect.objectContaining({
        sponsored: '',
        invoiceAmountCents: '250000',
        reportingPeriodInterval: 'month',
      }),
    })
    expect(paid?.default_payment_method).toBeUndefined()
  })
})

describe('the sponsorship sync', () => {
  it('applies a change committed while it was writing Stripe', async () => {
    const team = await activeSponsoredTeam()
    await extendSponsorship({
      organizationId: team.organizationId,
      endsAt: inDays(40),
      actor: admin,
    })
    const later = inDays(50)
    const original = stripeFake.subscriptions.update.getMockImplementation()
    let interleaved = false
    stripeFake.subscriptions.update.mockImplementation(async (id, params) => {
      if (!interleaved && params.cancel_at !== undefined) {
        interleaved = true
        await extendSponsorship({
          organizationId: team.organizationId,
          endsAt: later,
          actor: admin,
        })
      }
      if (!original) throw new Error('fake has no update implementation')
      return original(id, params)
    })
    try {
      await runSync(team.subscriptionId)
    } finally {
      if (original) stripeFake.subscriptions.update.mockImplementation(original)
    }
    // The run records nothing for the older revision; the newer change's own sync applies it.
    expect((await readLifecycle(team.subscriptionId)).appliedRevision).toBe(0)
    await runSync(team.subscriptionId)

    expect(stripeSubscription(team.stripeSubscriptionId).cancel_at).toBe(toSeconds(later))
    expect(await readLifecycle(team.subscriptionId)).toMatchObject({
      revision: 2,
      appliedRevision: 2,
    })
  })

  it('records nothing while the paid phase Stripe holds is on other terms', async () => {
    const team = await activeSponsoredTeam(3)
    await continueOnCard(team.ownerId, team.organizationId)
    const before = await readLifecycle(team.subscriptionId)
    const original = stripeFake.subscriptionSchedules.update.getMockImplementation()
    if (!original) throw new Error('fake has no schedule update implementation')
    // The schedule lands at the right dates, but the paid phase on one seat.
    stripeFake.subscriptionSchedules.update.mockImplementationOnce(async (id, params) =>
      original(id, {
        ...params,
        phases: params.phases.map((phase, index) =>
          index === 1
            ? { ...phase, items: phase.items.map((item) => ({ ...item, quantity: 1 })) }
            : phase
        ),
      })
    )

    await expect(runSync(team.subscriptionId)).rejects.toThrow('does not yet hold')

    expect((await readLifecycle(team.subscriptionId)).appliedRevision).toBe(before.appliedRevision)
  })

  it('leaves the latest change in Stripe when an older sync writes Stripe last', async () => {
    const team = await activeSponsoredTeam()
    const older = inDays(40)
    const later = inDays(50)
    await extendSponsorship({ organizationId: team.organizationId, endsAt: older, actor: admin })

    const original = stripeFake.subscriptions.update.getMockImplementation()
    if (!original) throw new Error('fake has no update implementation')
    const olderWriteEntered = createDeferred<void>()
    const releaseOlderWrite = createDeferred<void>()
    stripeFake.subscriptions.update.mockImplementation(async (id, params) => {
      if (params.cancel_at === toSeconds(older)) {
        olderWriteEntered.resolve()
        await releaseOlderWrite.promise
      }
      return original(id, params)
    })
    try {
      const olderSync = runSync(team.subscriptionId)
      await olderWriteEntered.promise
      await extendSponsorship({ organizationId: team.organizationId, endsAt: later, actor: admin })
      // The newer sync does not interleave with the older one's write: it defers, writing nothing.
      expect(await runSync(team.subscriptionId)).toMatchObject({ outcome: 'deferred' })
      releaseOlderWrite.resolve()
      // The older sync finds the revision moved after its write and records nothing.
      await olderSync
    } finally {
      stripeFake.subscriptions.update.mockImplementation(original)
    }
    expect(stripeSubscription(team.stripeSubscriptionId).cancel_at).toBe(toSeconds(older))
    // The deferred sync runs again once the lease is free and applies the latest change.
    await runSync(team.subscriptionId)

    expect(stripeSubscription(team.stripeSubscriptionId).cancel_at).toBe(toSeconds(later))
    expect(await readLifecycle(team.subscriptionId)).toMatchObject({
      revision: 2,
      appliedRevision: 2,
    })
  })

  it('converges on one schedule when it runs again after creating one', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    stripeFake.subscriptionSchedules.update.mockRejectedValueOnce(new Error('Stripe timed out'))
    await expect(runSync(team.subscriptionId)).rejects.toThrow('Stripe timed out')
    await runSync(team.subscriptionId)

    expect(stripeFake.subscriptionSchedules.create).toHaveBeenCalledTimes(1)
    expect(stripeSchedule(team.stripeSubscriptionId)?.phases).toHaveLength(2)
    expect((await readLifecycle(team.subscriptionId)).appliedRevision).toBe(1)
  })
})

describe('the paid phase starting', () => {
  it('turns the row into an ordinary paid Team subscription', async () => {
    const team = await activeSponsoredTeam(2)
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)

    await handleSponsorshipContinuationStarted(startPaidPhase(team.stripeSubscriptionId))

    const row = await readRow(team.subscriptionId)
    expect(await isSponsored(team.subscriptionId)).toBe(false)
    expect(row.sponsorship?.continuedAt).not.toBeNull()
    expect(row.sponsorship?.endsAt.toISOString()).toBe(team.endsAt)

    // Overage, seat changes and the owner's usage limit now apply as on any paid Team.
    if (!row.periodStart || !row.periodEnd) throw new Error('period missing')
    await db.insert(usageLog).values({
      id: generateId(),
      userId: team.ownerId,
      category: 'model',
      source: 'workflow',
      description: 'continued overage test',
      cost: '5000',
      billingEntityType: 'organization',
      billingEntityId: team.organizationId,
      billingPeriodStart: row.periodStart,
      billingPeriodEnd: row.periodEnd,
      createdAt: new Date(row.periodStart.getTime() + 1000),
    })
    expect(await calculateSubscriptionOverage(row)).toBeGreaterThan(0)
    const reconciled = await reconcileOrganizationSeats({
      organizationId: team.organizationId,
      reason: 'member-added',
    })
    expect(reconciled).not.toMatchObject({ reason: 'Sponsored seats are fixed by an admin' })
    expect((await updateOrganizationUsageLimit(team.organizationId, 10_000)).success).toBe(true)
    expect(
      await getOrganizationSponsorship.execute({
        principal: asOwner(team.ownerId),
        input: { organizationId: team.organizationId },
      })
    ).toEqual({ sponsorship: null })
  })

  it('releases the schedule, so a period-end cancel on the paid subscription reaches Stripe', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    await handleSponsorshipContinuationStarted(startPaidPhase(team.stripeSubscriptionId))

    expect(stripeSchedule(team.stripeSubscriptionId)?.status).toBe('released')
    await syncPeriodEndCancel(team)
    expect(stripeSubscription(team.stripeSubscriptionId).cancel_at_period_end).toBe(true)
  })

  /**
   * A sponsored Enterprise pilot converted to a $2,500 contract with 24,000 configured credits and
   * $100 of prepaid credit, whose Stripe subscription carries the pilot's Enterprise terms, up to
   * the moment its paid phase starts in Stripe.
   */
  async function enterprisePilotAtPaidPhase() {
    const team = await activeSponsoredTeam()
    await makeEnterprisePilot(team.subscriptionId)
    const sub = stripeSubscription(team.stripeSubscriptionId)
    const { subscriptionId: _checkoutRowId, ...issuedMetadata } = sub.metadata
    sub.metadata = {
      ...issuedMetadata,
      plan: 'enterprise',
      referenceId: team.organizationId,
      seats: '5',
      invoiceAmountCents: '100000',
      usageLimitCredits: '24000',
    }
    await grantDashboardOrganizationBalance(team.organizationId, 100, 'prize', generateId(), admin)
    await convertSponsorship({
      organizationId: team.organizationId,
      enterprise: { invoiceAmountUsd: 2500, billingInterval: 'month' },
      actor: admin,
    })
    await runSync(team.subscriptionId)
    const paidPhaseStarted = startPaidPhase(team.stripeSubscriptionId)
    const [item] = sub.items.data
    Object.assign(item.price, { currency: 'usd', unit_amount: 250_000 })
    Object.assign(item.price.recurring, { interval_count: 1 })
    return { team, paidPhaseStarted }
  }

  async function readUsageLimit(organizationId: string): Promise<number> {
    const [org] = await db
      .select({ limit: organization.orgUsageLimit })
      .from(organization)
      .where(eq(organization.id, organizationId))
    return Number(org?.limit)
  }

  it('prices a pilot as its contract after the one delivery that starts its paid phase', async () => {
    const { team, paidPhaseStarted } = await enterprisePilotAtPaidPhase()

    await handleStripeSubscriptionChange(paidPhaseStarted)

    expect((await readLifecycle(team.subscriptionId)).continuedAt).not.toBeNull()
    // 24,000 credits at 200 per dollar, plus the $100 prepaid credit the contract now counts.
    expect(await readUsageLimit(team.organizationId)).toBe(220)
  })

  it('prices a pilot as its contract on redelivery when a sponsorship write deferred the first', async () => {
    const { team, paidPhaseStarted } = await enterprisePilotAtPaidPhase()
    const releaseLease = createDeferred<void>()
    const leaseHeld = createDeferred<void>()
    const holder = withSponsorshipStripeLease(team.stripeSubscriptionId, async () => {
      leaseHeld.resolve()
      await releaseLease.promise
    })
    await leaseHeld.promise
    try {
      await expect(handleStripeSubscriptionChange(paidPhaseStarted)).rejects.toMatchObject({
        name: 'SponsorshipStripeBusyError',
      })
      expect((await readLifecycle(team.subscriptionId)).continuedAt).toBeNull()
    } finally {
      releaseLease.resolve()
      await holder
    }

    await handleStripeSubscriptionChange(paidPhaseStarted)

    expect((await readLifecycle(team.subscriptionId)).continuedAt).not.toBeNull()
    expect(await readUsageLimit(team.organizationId)).toBe(220)
  })

  it("leaves a continued Enterprise pilot's credit and limit alone when its last sponsored period closes", async () => {
    const team = await activeSponsoredTeam()
    await makeEnterprisePilot(team.subscriptionId)
    // Granted during the pilot, the credit waits for the contract.
    await grantDashboardOrganizationBalance(team.organizationId, 100, 'prize', generateId(), admin)
    await db
      .update(organization)
      .set({ orgUsageLimit: '1234' })
      .where(eq(organization.id, team.organizationId))
    await convertSponsorship({
      organizationId: team.organizationId,
      enterprise: { invoiceAmountUsd: 2500, billingInterval: 'month' },
      actor: admin,
    })
    await runSync(team.subscriptionId)
    await handleSponsorshipContinuationStarted(startPaidPhase(team.stripeSubscriptionId))

    // A contract billed on its Stripe period, so the close reaches the money path.
    const continued = await readRow(team.subscriptionId)
    const { reportingPeriodInterval, ...metadata } = continued.metadata as Record<string, unknown>
    const paidPeriodStart = new Date((await readLifecycle(team.subscriptionId)).endsAt)
    await db
      .update(subscription)
      .set({
        metadata,
        periodStart: paidPeriodStart,
        lastClosedPeriodStart: new Date(paidPeriodStart.getTime() - 30 * DAY_MS),
      })
      .where(eq(subscription.id, team.subscriptionId))
    // Far past anything the pilot's plan includes, so spending credit on it would show.
    await db.insert(usageLog).values({
      id: generateId(),
      userId: team.ownerId,
      category: 'model',
      source: 'workflow',
      description: 'pilot usage',
      cost: '100000',
      billingEntityType: 'organization',
      billingEntityId: team.organizationId,
      billingPeriodStart: new Date(paidPeriodStart.getTime() - 30 * DAY_MS),
      billingPeriodEnd: paidPeriodStart,
      createdAt: new Date(paidPeriodStart.getTime() - 29 * DAY_MS),
    })

    const closed = await closeElapsedBillingPeriod(await readRow(team.subscriptionId), {
      bypassSettlementGrace: true,
    })

    expect(closed.status).toBe('closed')
    const [org] = await db
      .select({ creditBalance: organization.creditBalance, limit: organization.orgUsageLimit })
      .from(organization)
      .where(eq(organization.id, team.organizationId))
    expect(Number(org?.creditBalance)).toBe(100)
    expect(Number(org?.limit)).toBe(1234)
  })

  // Stripe may stamp the last sponsored period's rows with the end that period was expected to
  // run to, after the paid phase started at the sponsorship's end.
  it.each([
    ['stamped to the sponsorship end', 0],
    ['stamped past the sponsorship end', 10 * DAY_MS],
  ])(
    'closes the last sponsored period as sponsored when the sweep runs after the paid phase started, its rows %s',
    async (_stamp, stampedPastEndMs) => {
      const team = await activeSponsoredTeam(3)
      await grantDashboardOrganizationBalance(
        team.organizationId,
        100,
        'prize',
        generateId(),
        admin
      )
      await continueOnCard(team.ownerId, team.organizationId)
      await runSync(team.subscriptionId)
      await handleSponsorshipContinuationStarted(startPaidPhase(team.stripeSubscriptionId))

      // The renewal webhook has moved the row into the paid period, which starts where the
      // sponsorship ended; the period before it, still unclosed, was sponsored.
      const paidPeriodStart = new Date((await readLifecycle(team.subscriptionId)).endsAt)
      const sponsoredPeriodStart = new Date(paidPeriodStart.getTime() - 30 * DAY_MS)
      await db
        .update(subscription)
        .set({ periodStart: paidPeriodStart, lastClosedPeriodStart: sponsoredPeriodStart })
        .where(eq(subscription.id, team.subscriptionId))
      const row = await readRow(team.subscriptionId)
      expect(await isSponsored(team.subscriptionId)).toBe(false)
      const allowance = getOrgIncludedUsageDollars(row)
      const weekOfRefresh = getPlanWeeklyRefreshDollars(row.plan) * (row.seats ?? 1)
      // 150 past the allowance: 100 is funded by credit, and the rest was sponsored usage.
      await db.insert(usageLog).values({
        id: generateId(),
        userId: team.ownerId,
        category: 'model',
        source: 'workflow',
        description: 'sponsored usage past the allowance',
        cost: String(allowance + weekOfRefresh + 150),
        billingEntityType: 'organization',
        billingEntityId: team.organizationId,
        billingPeriodStart: sponsoredPeriodStart,
        billingPeriodEnd: new Date(paidPeriodStart.getTime() + stampedPastEndMs),
        createdAt: new Date(sponsoredPeriodStart.getTime() + DAY_MS),
      })
      // The owner sets the paid period's limit before the sweep reaches the sponsored period.
      expect((await updateOrganizationUsageLimit(team.organizationId, 10_000)).success).toBe(true)

      const closed = await closeElapsedBillingPeriod(row, { bypassSettlementGrace: true })

      expect(closed.status).toBe('closed')
      const [org] = await db
        .select({ creditBalance: organization.creditBalance, limit: organization.orgUsageLimit })
        .from(organization)
        .where(eq(organization.id, team.organizationId))
      expect(Number(org?.creditBalance)).toBe(0)
      // The paid period keeps the limit its owner chose, as any paid Team's close does.
      expect(Number(org?.limit)).toBe(10_000)
      const invoices = await db
        .select({ id: outboxEvent.id })
        .from(outboxEvent)
        .where(
          sql`${outboxEvent.eventType} = ${OUTBOX_EVENT_TYPES.STRIPE_THRESHOLD_OVERAGE_INVOICE} and ${outboxEvent.payload} ->> 'stripeSubscriptionId' = ${team.stripeSubscriptionId}`
        )
      expect(invoices).toHaveLength(0)
    }
  )

  it("keeps the paid Team's limit when the paid phase started after the close read the row", async () => {
    const team = await activeSponsoredTeam(3)
    await grantDashboardOrganizationBalance(team.organizationId, 100, 'prize', generateId(), admin)
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    const paidPeriodStart = new Date(toSeconds(team.endsAt) * 1000)
    const sponsoredPeriodStart = new Date(paidPeriodStart.getTime() - 30 * DAY_MS)
    await db
      .update(subscription)
      .set({ periodStart: paidPeriodStart, lastClosedPeriodStart: sponsoredPeriodStart })
      .where(eq(subscription.id, team.subscriptionId))
    const allowance = getOrgIncludedUsageDollars(await readRow(team.subscriptionId))
    const weekOfRefresh = getPlanWeeklyRefreshDollars((await readRow(team.subscriptionId)).plan) * 3
    await db.insert(usageLog).values({
      id: generateId(),
      userId: team.ownerId,
      category: 'model',
      source: 'workflow',
      description: 'sponsored usage past the allowance',
      cost: String(allowance + weekOfRefresh + 50),
      billingEntityType: 'organization',
      billingEntityId: team.organizationId,
      billingPeriodStart: sponsoredPeriodStart,
      billingPeriodEnd: paidPeriodStart,
      createdAt: new Date(sponsoredPeriodStart.getTime() + DAY_MS),
    })
    // The sweep reads the row while still sponsored; the paid phase starts before its close runs,
    // and the owner sets the paid Team's limit.
    const staleRow = await readRow(team.subscriptionId)
    await handleSponsorshipContinuationStarted(startPaidPhase(team.stripeSubscriptionId))
    await db
      .update(organization)
      .set({ orgUsageLimit: '5000' })
      .where(eq(organization.id, team.organizationId))

    await closeElapsedBillingPeriod(staleRow, { bypassSettlementGrace: true })

    const [org] = await db
      .select({ creditBalance: organization.creditBalance, limit: organization.orgUsageLimit })
      .from(organization)
      .where(eq(organization.id, team.organizationId))
    expect(Number(org?.creditBalance)).toBeCloseTo(50, 6)
    expect(Number(org?.limit)).toBe(5000)
  })

  it('gives the last sponsored period its sponsored seats after the paid Team shrank', async () => {
    const team = await activeSponsoredTeam(3)
    await grantDashboardOrganizationBalance(team.organizationId, 100, 'prize', generateId(), admin)
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    await handleSponsorshipContinuationStarted(startPaidPhase(team.stripeSubscriptionId))

    const paidPeriodStart = new Date((await readLifecycle(team.subscriptionId)).endsAt)
    const sponsoredPeriodStart = new Date(paidPeriodStart.getTime() - 30 * DAY_MS)
    const sponsoredRow = await readRow(team.subscriptionId)
    const allowance = getOrgIncludedUsageDollars(sponsoredRow)
    const weekOfRefresh = getPlanWeeklyRefreshDollars(sponsoredRow.plan) * 3
    // The paid Team reconciled down to its one member before the sweep reached the last
    // sponsored period.
    await db
      .update(subscription)
      .set({ periodStart: paidPeriodStart, lastClosedPeriodStart: sponsoredPeriodStart, seats: 1 })
      .where(eq(subscription.id, team.subscriptionId))
    // 50 past the three sponsored seats' allowance, which credit funds.
    await db.insert(usageLog).values({
      id: generateId(),
      userId: team.ownerId,
      category: 'model',
      source: 'workflow',
      description: 'sponsored usage past the allowance',
      cost: String(allowance + weekOfRefresh + 50),
      billingEntityType: 'organization',
      billingEntityId: team.organizationId,
      billingPeriodStart: sponsoredPeriodStart,
      billingPeriodEnd: paidPeriodStart,
      createdAt: new Date(sponsoredPeriodStart.getTime() + DAY_MS),
    })

    const closed = await closeElapsedBillingPeriod(await readRow(team.subscriptionId), {
      bypassSettlementGrace: true,
    })

    expect(closed.status).toBe('closed')
    const [org] = await db
      .select({ creditBalance: organization.creditBalance })
      .from(organization)
      .where(eq(organization.id, team.organizationId))
    expect(Number(org?.creditBalance)).toBeCloseTo(50, 6)
  })

  it("closes only the last sponsored period after missed sweeps, never an older period's rows", async () => {
    const team = await activeSponsoredTeam(3)
    await grantDashboardOrganizationBalance(team.organizationId, 100, 'prize', generateId(), admin)
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    await handleSponsorshipContinuationStarted(startPaidPhase(team.stripeSubscriptionId))

    // Sweeps were missed for three periods; the last sponsored one logged nothing, an older one
    // went far past its allowance.
    const paidPeriodStart = new Date(toSeconds(team.endsAt) * 1000)
    const olderPeriodStart = new Date(paidPeriodStart.getTime() - 60 * DAY_MS)
    await db
      .update(subscription)
      .set({
        periodStart: paidPeriodStart,
        lastClosedPeriodStart: new Date(paidPeriodStart.getTime() - 90 * DAY_MS),
      })
      .where(eq(subscription.id, team.subscriptionId))
    const row = await readRow(team.subscriptionId)
    const allowance = getOrgIncludedUsageDollars(row)
    await db.insert(usageLog).values({
      id: generateId(),
      userId: team.ownerId,
      category: 'model',
      source: 'workflow',
      description: 'usage in an older, missed period',
      cost: String(10 * allowance + 500),
      billingEntityType: 'organization',
      billingEntityId: team.organizationId,
      billingPeriodStart: olderPeriodStart,
      billingPeriodEnd: new Date(olderPeriodStart.getTime() + 30 * DAY_MS),
      createdAt: new Date(olderPeriodStart.getTime() + DAY_MS),
    })

    const closed = await closeElapsedBillingPeriod(row, { bypassSettlementGrace: true })

    expect(closed.status).toBe('closed')
    const [org] = await db
      .select({ creditBalance: organization.creditBalance })
      .from(organization)
      .where(eq(organization.id, team.organizationId))
    expect(Number(org?.creditBalance)).toBeCloseTo(100, 6)
  })

  it('restores drifted seats through the sponsorship sync, keeping a change made meanwhile', async () => {
    const team = await activeSponsoredTeam(3)
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    // An extension committed, its sync not yet run, when the seat repair arrives.
    const extendedTo = inDays(45)
    await extendSponsorship({
      organizationId: team.organizationId,
      endsAt: extendedTo,
      actor: admin,
    })
    // An older release reconciled the row, and the Stripe item, to the one member.
    await db.update(subscription).set({ seats: 1 }).where(eq(subscription.id, team.subscriptionId))
    stripeSubscription(team.stripeSubscriptionId).items.data[0].quantity = 1

    const reconciled = await reconcileOrganizationSeats({
      organizationId: team.organizationId,
      reason: 'member-added',
    })
    const eventId = reconciled.outboxEventId
    if (!eventId) throw new Error('seat sync not enqueued')
    const [event] = await db.select().from(outboxEvent).where(eq(outboxEvent.id, eventId))
    await billingOutboxHandlers[OUTBOX_EVENT_TYPES.STRIPE_SYNC_SUBSCRIPTION_SEATS](event?.payload, {
      eventId,
      eventType: OUTBOX_EVENT_TYPES.STRIPE_SYNC_SUBSCRIPTION_SEATS,
      attempts: 0,
      maxAttempts: 10,
      signal: new AbortController().signal,
      checkpointPayload: async () => {},
    })
    await runSync(team.subscriptionId)

    const [sponsored, paid] = stripeSchedule(team.stripeSubscriptionId)?.phases ?? []
    expect(sponsored).toMatchObject({
      end_date: toSeconds(extendedTo),
      items: [{ price: 'price_team_pro_tier_month', quantity: 3 }],
    })
    expect(paid).toMatchObject({
      start_date: toSeconds(extendedTo),
      items: [{ price: 'price_team_pro_tier_month', quantity: 3 }],
    })
    expect((await readRow(team.subscriptionId)).seats).toBe(3)
    expect((await readLifecycle(team.subscriptionId)).appliedRevision).toBe(
      (await readLifecycle(team.subscriptionId)).revision
    )
  })

  it('records the paid phase only after a sync already writing Stripe finishes', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    await extendSponsorship({
      organizationId: team.organizationId,
      endsAt: inDays(40),
      actor: admin,
    })

    const original = stripeFake.subscriptionSchedules.update.getMockImplementation()
    if (!original) throw new Error('fake has no schedule update implementation')
    const writeEntered = createDeferred<void>()
    const releaseWrite = createDeferred<void>()
    stripeFake.subscriptionSchedules.update.mockImplementationOnce(async (id, params) => {
      writeEntered.resolve()
      await releaseWrite.promise
      return original(id, params)
    })
    const sync = runSync(team.subscriptionId)
    await writeEntered.promise
    // The paid phase starts while the sync, past its checks, is writing the schedule: the webhook
    // fails fast so Stripe redelivers it, and writes nothing meanwhile.
    const paidPhaseStarted = startPaidPhase(team.stripeSubscriptionId)
    await expect(handleSponsorshipContinuationStarted(paidPhaseStarted)).rejects.toMatchObject({
      name: 'SponsorshipStripeBusyError',
    })
    expect(await isSponsored(team.subscriptionId)).toBe(true)
    releaseWrite.resolve()
    await sync
    // Stripe redelivers the webhook once the sync has finished.
    await handleSponsorshipContinuationStarted(paidPhaseStarted)

    const sub = stripeSubscription(team.stripeSubscriptionId)
    expect(sub.schedule).toBeNull()
    expect(sub.discounts).toEqual([])
    expect(await isSponsored(team.subscriptionId)).toBe(false)
    const lifecycle = await readLifecycle(team.subscriptionId)
    expect(lifecycle.appliedRevision).toBeLessThan(lifecycle.revision)
  })

  it('spends credit once on the last sponsored period when the paid phase started after an end request', async () => {
    const team = await activeSponsoredTeam(3)
    await grantDashboardOrganizationBalance(team.organizationId, 100, 'prize', generateId(), admin)
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    await endSponsorship({ organizationId: team.organizationId, actor: admin })
    // The end's cancel has not landed when Stripe starts the paid phase anyway.
    await handleSponsorshipContinuationStarted(startPaidPhase(team.stripeSubscriptionId))
    expect((await readLifecycle(team.subscriptionId)).continuedAt).toBeNull()

    // The renewal moved the row into the paid period, which starts where the sponsorship ended;
    // the sponsored period before it is unclosed, and its rows carry the longer natural end.
    const paidPeriodStart = new Date((await readLifecycle(team.subscriptionId)).endsAt)
    const sponsoredPeriodStart = new Date(paidPeriodStart.getTime() - 30 * DAY_MS)
    await db
      .update(subscription)
      .set({
        periodStart: paidPeriodStart,
        periodEnd: new Date(paidPeriodStart.getTime() + 30 * DAY_MS),
        lastClosedPeriodStart: sponsoredPeriodStart,
      })
      .where(eq(subscription.id, team.subscriptionId))
    const row = await readRow(team.subscriptionId)
    const allowance = getOrgIncludedUsageDollars(row)
    const weekOfRefresh = getPlanWeeklyRefreshDollars(row.plan) * (row.seats ?? 1)
    // 50 past the allowance, which the $100 of credit funds once.
    await db.insert(usageLog).values({
      id: generateId(),
      userId: team.ownerId,
      category: 'model',
      source: 'workflow',
      description: 'sponsored usage past the allowance',
      cost: String(allowance + weekOfRefresh + 50),
      billingEntityType: 'organization',
      billingEntityId: team.organizationId,
      billingPeriodStart: sponsoredPeriodStart,
      billingPeriodEnd: new Date(paidPeriodStart.getTime() + 10 * DAY_MS),
      createdAt: new Date(sponsoredPeriodStart.getTime() + DAY_MS),
    })

    // The end's cancel lands, and Stripe reports the subscription deleted.
    await runEnd(team.subscriptionId)
    await db
      .update(subscription)
      .set({ status: 'canceled', endedAt: new Date() })
      .where(eq(subscription.id, team.subscriptionId))
    await handleSubscriptionDeleted(await readRow(team.subscriptionId), `evt_${generateId()}`)

    const [org] = await db
      .select({ creditBalance: organization.creditBalance })
      .from(organization)
      .where(eq(organization.id, team.organizationId))
    expect(Number(org?.creditBalance)).toBeCloseTo(50, 6)
  })

  it('leaves the row sponsored on an update that still carries the sponsorship coupon', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    // The marker is gone but the coupon stays: only the coupon, which Stripe returns as an id
    // unless discounts are expanded, says the paid phase has not started.
    const sub = stripeSubscription(team.stripeSubscriptionId)
    sub.metadata = { ...sub.metadata, sponsored: '' }

    await handleSponsorshipContinuationStarted(subscriptionUpdated(team.stripeSubscriptionId))

    expect(await isSponsored(team.subscriptionId)).toBe(true)
  })

  it('ignores a sponsorship that is not continuing', async () => {
    const team = await activeSponsoredTeam()
    const sub = stripeSubscription(team.stripeSubscriptionId)
    sub.discounts = []
    sub.metadata = { ...sub.metadata, sponsored: '' }
    await handleSponsorshipContinuationStarted(subscriptionUpdated(team.stripeSubscriptionId))
    expect(await isSponsored(team.subscriptionId)).toBe(true)
  })

  it('refuses a change once the end date passed while the paid phase runs unrecorded', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    startPaidPhase(team.stripeSubscriptionId)
    await db
      .update(subscriptionSponsorship)
      .set({ endsAt: fromNow(-60_000) })
      .where(eq(subscriptionSponsorship.subscriptionId, team.subscriptionId))

    await expect(
      extendSponsorship({ organizationId: team.organizationId, endsAt: inDays(90), actor: admin })
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(stripeSubscription(team.stripeSubscriptionId).discounts).toEqual([])
  })

  it('applies nothing when a sync runs after the paid phase released its schedule', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    startPaidPhase(team.stripeSubscriptionId)
    const schedule = stripeSchedule(team.stripeSubscriptionId)
    if (!schedule) throw new Error('no schedule')
    await stripeFake.subscriptionSchedules.release(schedule.id)
    const schedulesCreated = stripeFake.subscriptionSchedules.create.mock.calls.length
    const appliedRevision = (await readLifecycle(team.subscriptionId)).appliedRevision

    await runSync(team.subscriptionId)

    const sub = stripeSubscription(team.stripeSubscriptionId)
    expect(stripeFake.subscriptionSchedules.create).toHaveBeenCalledTimes(schedulesCreated)
    expect(sub.schedule).toBeNull()
    expect(sub.discounts).toEqual([])
    expect(sub.metadata.sponsorshipEndsAt).toBeUndefined()
    expect((await readLifecycle(team.subscriptionId)).appliedRevision).toBe(appliedRevision)
  })

  it('honors an end request whose Stripe cancel had not landed when the paid phase started', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    await endSponsorship({ organizationId: team.organizationId, actor: admin })

    await handleSponsorshipContinuationStarted(startPaidPhase(team.stripeSubscriptionId))

    // No continuation is recorded; the end's cancel is still queued and ends the subscription.
    expect((await readLifecycle(team.subscriptionId)).continuedAt).toBeNull()
    expect(await pendingEnd(team.subscriptionId)).not.toBeNull()
    await runEnd(team.subscriptionId)
    expect(stripeSubscription(team.stripeSubscriptionId).status).toBe('canceled')
  })

  it('honors an end request committed while the paid-phase start was reading Stripe', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    const original = stripeFake.subscriptionSchedules.release.getMockImplementation()
    if (!original) throw new Error('fake has no schedule release implementation')
    // The end request commits after the handler's pre-check, while it releases the schedule.
    stripeFake.subscriptionSchedules.release.mockImplementationOnce(async (id: string) => {
      await endSponsorship({ organizationId: team.organizationId, actor: admin })
      return original(id)
    })

    await handleSponsorshipContinuationStarted(startPaidPhase(team.stripeSubscriptionId))

    expect((await readLifecycle(team.subscriptionId)).continuedAt).toBeNull()
    expect(await pendingEnd(team.subscriptionId)).not.toBeNull()
  })

  it('ends a sponsorship whose withdraw never reached Stripe when the paid phase starts', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    // The owner withdraws; the sync that would remove the paid phase has not run.
    await withdrawSponsorshipContinuationUseCase.execute({
      principal: asOwner(team.ownerId),
      input: { organizationId: team.organizationId },
    })

    await handleSponsorshipContinuationStarted(startPaidPhase(team.stripeSubscriptionId))

    const lifecycle = await readLifecycle(team.subscriptionId)
    expect(lifecycle.continuedAt).toBeNull()
    expect(lifecycle.endRequestedAt).not.toBeNull()
    expect(await pendingEnd(team.subscriptionId)).not.toBeNull()
  })

  it('voids what Stripe invoiced for a paid phase that started after an end request', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    await endSponsorship({ organizationId: team.organizationId, actor: admin })
    const paidPhaseStarted = startPaidPhase(team.stripeSubscriptionId)
    const paidStart = toSeconds(team.endsAt)
    stripeFake.state.invoices.push({
      id: `in_${generateId()}`,
      subscription: team.stripeSubscriptionId,
      status: 'open',
      total: 12_000,
      lines: { data: [{ period: { start: paidStart, end: paidStart + 30 * 86_400 } }] },
    })

    await handleSponsorshipContinuationStarted(paidPhaseStarted)

    // The webhook only records the end; its end event is the one writer of the cancel and voids.
    expect(stripeFake.state.invoices[0]?.status).toBe('open')
    expect((await readLifecycle(team.subscriptionId)).continuedAt).toBeNull()
    await runEnd(team.subscriptionId)
    expect(stripeFake.state.invoices[0]?.status).toBe('void')
    expect(stripeSubscription(team.stripeSubscriptionId).status).toBe('canceled')
  })

  it('voids the paid phase Stripe started before an extension that never reached it', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    await extendSponsorship({
      organizationId: team.organizationId,
      endsAt: inDays(60),
      actor: admin,
    })
    await endSponsorship({ organizationId: team.organizationId, actor: admin })
    const paidPhaseStarted = startPaidPhase(team.stripeSubscriptionId)
    const paidStart = toSeconds(team.endsAt)
    stripeFake.state.invoices.push({
      id: `in_${generateId()}`,
      subscription: team.stripeSubscriptionId,
      status: 'open',
      total: 12_000,
      lines: { data: [{ period: { start: paidStart, end: paidStart + 30 * 86_400 } }] },
    })

    await handleSponsorshipContinuationStarted(paidPhaseStarted)
    await runEnd(team.subscriptionId)

    expect(stripeFake.state.invoices[0]?.status).toBe('void')
  })

  it("voids the paid phase's draft invoice, which Stripe would otherwise finalize and charge", async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    await endSponsorship({ organizationId: team.organizationId, actor: admin })
    const paidPhaseStarted = startPaidPhase(team.stripeSubscriptionId)
    const paidStart = toSeconds(team.endsAt)
    stripeFake.state.invoices.push({
      id: `in_${generateId()}`,
      subscription: team.stripeSubscriptionId,
      status: 'draft',
      total: 12_000,
      lines: { data: [{ period: { start: paidStart, end: paidStart + 30 * 86_400 } }] },
    })

    await handleSponsorshipContinuationStarted(paidPhaseStarted)
    await runEnd(team.subscriptionId)

    expect(stripeFake.state.invoices[0]).toMatchObject({ status: 'void', auto_advance: false })
    expect(stripeSubscription(team.stripeSubscriptionId).status).toBe('canceled')
  })

  it('reports a change that could not reach Stripe before the sponsorship ended', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    await withdrawSponsorshipContinuationUseCase.execute({
      principal: asOwner(team.ownerId),
      input: { organizationId: team.organizationId },
    })
    // The sync runs only after the end date passed.
    await db
      .update(subscriptionSponsorship)
      .set({ endsAt: fromNow(-60_000) })
      .where(eq(subscriptionSponsorship.subscriptionId, team.subscriptionId))

    await expect(runSync(team.subscriptionId)).rejects.toMatchObject({
      name: 'OutboxPermanentError',
    })
  })

  it('spends credit on a sponsored period Stripe renewed past an earlier end that never reached it', async () => {
    const team = await activeSponsoredTeam(3, 60)
    await grantDashboardOrganizationBalance(team.organizationId, 100, 'prize', generateId(), admin)
    // An admin moved the end earlier; its sync never landed, so Stripe kept billing on the coupon
    // and renewed a period that starts after that end.
    await extendSponsorship({
      organizationId: team.organizationId,
      endsAt: inDays(2),
      actor: admin,
    })
    await db
      .update(subscriptionSponsorship)
      .set({ endsAt: fromNow(-20 * DAY_MS) })
      .where(eq(subscriptionSponsorship.subscriptionId, team.subscriptionId))

    const closedStart = new Date(Date.now() - 15 * DAY_MS)
    const renewedStart = new Date(Date.now() - DAY_MS)
    await db
      .update(subscription)
      .set({ periodStart: renewedStart, lastClosedPeriodStart: closedStart })
      .where(eq(subscription.id, team.subscriptionId))
    const row = await readRow(team.subscriptionId)
    const allowance = getOrgIncludedUsageDollars(row)
    const weekOfRefresh = getPlanWeeklyRefreshDollars(row.plan) * (row.seats ?? 1)
    await db.insert(usageLog).values({
      id: generateId(),
      userId: team.ownerId,
      category: 'model',
      source: 'workflow',
      description: 'usage in a period Stripe still billed on the coupon',
      cost: String(allowance + weekOfRefresh + 50),
      billingEntityType: 'organization',
      billingEntityId: team.organizationId,
      billingPeriodStart: closedStart,
      billingPeriodEnd: renewedStart,
      createdAt: new Date(closedStart.getTime() + DAY_MS),
    })

    const closed = await closeElapsedBillingPeriod(row, { bypassSettlementGrace: true })

    expect(closed.status).toBe('closed')
    const [org] = await db
      .select({ creditBalance: organization.creditBalance })
      .from(organization)
      .where(eq(organization.id, team.organizationId))
    expect(Number(org?.creditBalance)).toBeCloseTo(50, 6)
  })

  it('closes the periods up to a later paid-phase start as sponsored when a shortened end never reached Stripe', async () => {
    const team = await activeSponsoredTeam(3)
    await grantDashboardOrganizationBalance(team.organizationId, 100, 'prize', generateId(), admin)
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    // An admin moves the end earlier, but its sync never runs: Stripe starts the paid phase on
    // the old, later date.
    await extendSponsorship({
      organizationId: team.organizationId,
      endsAt: inDays(2),
      actor: admin,
    })
    await handleSponsorshipContinuationStarted(startPaidPhase(team.stripeSubscriptionId))

    const paidPeriodStart = new Date(toSeconds(team.endsAt) * 1000)
    const sponsoredPeriodStart = new Date(paidPeriodStart.getTime() - 30 * DAY_MS)
    await db
      .update(subscription)
      .set({ periodStart: paidPeriodStart, lastClosedPeriodStart: sponsoredPeriodStart })
      .where(eq(subscription.id, team.subscriptionId))
    const row = await readRow(team.subscriptionId)
    const allowance = getOrgIncludedUsageDollars(row)
    const weekOfRefresh = getPlanWeeklyRefreshDollars(row.plan) * (row.seats ?? 1)
    await db.insert(usageLog).values({
      id: generateId(),
      userId: team.ownerId,
      category: 'model',
      source: 'workflow',
      description: 'usage in a period Stripe still billed on the coupon',
      // 150 past the allowance: credit funds 100, and a paid close would invoice the rest.
      cost: String(allowance + weekOfRefresh + 150),
      billingEntityType: 'organization',
      billingEntityId: team.organizationId,
      billingPeriodStart: sponsoredPeriodStart,
      billingPeriodEnd: paidPeriodStart,
      createdAt: new Date(sponsoredPeriodStart.getTime() + DAY_MS),
    })

    const closed = await closeElapsedBillingPeriod(row, { bypassSettlementGrace: true })

    expect(closed.status).toBe('closed')
    const [org] = await db
      .select({ creditBalance: organization.creditBalance })
      .from(organization)
      .where(eq(organization.id, team.organizationId))
    expect(Number(org?.creditBalance)).toBeCloseTo(0, 6)
    const invoices = await db
      .select({ id: outboxEvent.id })
      .from(outboxEvent)
      .where(
        sql`${outboxEvent.eventType} = ${OUTBOX_EVENT_TYPES.STRIPE_THRESHOLD_OVERAGE_INVOICE} and ${outboxEvent.payload} ->> 'stripeSubscriptionId' = ${team.stripeSubscriptionId}`
      )
    expect(invoices).toHaveLength(0)
  })

  it('closes only the latest renewed period after an end date that never reached Stripe', async () => {
    const team = await activeSponsoredTeam(3, 60)
    await grantDashboardOrganizationBalance(team.organizationId, 1000, 'prize', generateId(), admin)
    // January closed; an admin moved the end to mid-January, the sync never landed, and Stripe
    // renewed into February and then March.
    const january = fromNow(-90 * DAY_MS)
    const february = fromNow(-60 * DAY_MS)
    const march = fromNow(-30 * DAY_MS)
    await db
      .update(subscriptionSponsorship)
      .set({ endsAt: fromNow(-75 * DAY_MS) })
      .where(eq(subscriptionSponsorship.subscriptionId, team.subscriptionId))
    await db
      .update(subscription)
      .set({ periodStart: march, lastClosedPeriodStart: january })
      .where(eq(subscription.id, team.subscriptionId))
    const row = await readRow(team.subscriptionId)
    const allowance = getOrgIncludedUsageDollars(row)
    const usage = (cost: number, start: Date, end: Date) => ({
      id: generateId(),
      userId: team.ownerId,
      category: 'model' as const,
      source: 'workflow' as const,
      description: 'usage while Stripe still billed on the coupon',
      cost: String(cost),
      billingEntityType: 'organization' as const,
      billingEntityId: team.organizationId,
      billingPeriodStart: start,
      billingPeriodEnd: end,
      createdAt: new Date(start.getTime() + DAY_MS),
    })
    // January sat almost idle; February went 50 past its allowance.
    await db
      .insert(usageLog)
      .values([usage(1, january, february), usage(2 * allowance + 50, february, march)])

    const closed = await closeElapsedBillingPeriod(row, { bypassSettlementGrace: true })

    expect(closed.status).toBe('closed')
    const [org] = await db
      .select({ creditBalance: organization.creditBalance })
      .from(organization)
      .where(eq(organization.id, team.organizationId))
    // February alone pays from credit: $110 past its own month's included usage. Summed with
    // January, January's idle allowance offset all but $50 of it.
    expect(Number(org?.creditBalance)).toBeCloseTo(890, 6)
  })

  it('closes the first paid period as paid when an extension never reached Stripe', async () => {
    const team = await activeSponsoredTeam(3)
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    // An extension commits, but its sync never runs before Stripe starts the paid phase on the
    // original end date.
    const extendedTo = inDays(60)
    await extendSponsorship({
      organizationId: team.organizationId,
      endsAt: extendedTo,
      actor: admin,
    })
    await handleSponsorshipContinuationStarted(startPaidPhase(team.stripeSubscriptionId))
    // The paid phase is recorded where Stripe started it; the end date stays as the admin set it.
    const lifecycle = await readLifecycle(team.subscriptionId)
    expect(lifecycle.continuedAt?.getTime()).toBe(toSeconds(team.endsAt) * 1000)
    expect(toSeconds(lifecycle.endsAt)).toBe(toSeconds(extendedTo))

    const paidPeriodStart = new Date(toSeconds(team.endsAt) * 1000)
    const nextPeriodStart = new Date(paidPeriodStart.getTime() + 30 * DAY_MS)
    await db
      .update(subscription)
      .set({ periodStart: nextPeriodStart, lastClosedPeriodStart: paidPeriodStart })
      .where(eq(subscription.id, team.subscriptionId))
    const row = await readRow(team.subscriptionId)
    const allowance = getOrgIncludedUsageDollars(row)
    const weekOfRefresh = getPlanWeeklyRefreshDollars(row.plan) * (row.seats ?? 1)
    await db.insert(usageLog).values({
      id: generateId(),
      userId: team.ownerId,
      category: 'model',
      source: 'workflow',
      description: 'first paid period usage past the allowance',
      cost: String(allowance + weekOfRefresh + 200),
      billingEntityType: 'organization',
      billingEntityId: team.organizationId,
      billingPeriodStart: paidPeriodStart,
      billingPeriodEnd: nextPeriodStart,
      createdAt: new Date(paidPeriodStart.getTime() + DAY_MS),
    })

    const closed = await closeElapsedBillingPeriod(row, { bypassSettlementGrace: true })

    expect(closed.status).toBe('closed')
    const invoices = await db
      .select({ id: outboxEvent.id })
      .from(outboxEvent)
      .where(
        sql`${outboxEvent.eventType} = ${OUTBOX_EVENT_TYPES.STRIPE_THRESHOLD_OVERAGE_INVOICE} and ${outboxEvent.payload} ->> 'stripeSubscriptionId' = ${team.stripeSubscriptionId}`
      )
    expect(invoices).toHaveLength(1)
  })

  it('stops further lifecycle changes once the row continued', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    await handleSponsorshipContinuationStarted(startPaidPhase(team.stripeSubscriptionId))
    await expect(
      extendSponsorship({ organizationId: team.organizationId, endsAt: inDays(90), actor: admin })
    ).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('ending a sponsorship now', () => {
  it('cancels the Stripe subscription and is safe to repeat', async () => {
    const team = await activeSponsoredTeam()
    const ended = await endSponsorship({ organizationId: team.organizationId, actor: admin })
    expect(ended.status).toBe('ending')
    expect((await readLifecycle(team.subscriptionId)).endRequestedAt).not.toBeNull()
    await runEnd(team.subscriptionId)
    expect(stripeSubscription(team.stripeSubscriptionId).status).toBe('canceled')

    await endSponsorship({ organizationId: team.organizationId, actor: admin })
    await runEnd(team.subscriptionId)
    expect(stripeFake.subscriptions.cancel).toHaveBeenCalledTimes(1)
  })

  it('retries the Stripe cancel until it lands', async () => {
    const team = await activeSponsoredTeam()
    await endSponsorship({ organizationId: team.organizationId, actor: admin })
    stripeFake.subscriptions.cancel.mockRejectedValueOnce(new Error('Stripe timed out'))
    await expect(runEnd(team.subscriptionId)).rejects.toThrow('Stripe timed out')
    expect(stripeSubscription(team.stripeSubscriptionId).status).not.toBe('canceled')

    await runEnd(team.subscriptionId)
    expect(stripeSubscription(team.stripeSubscriptionId).status).toBe('canceled')
  })

  it('cancels through the schedule when the organization was continuing', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    await endSponsorship({ organizationId: team.organizationId, actor: admin })
    await runEnd(team.subscriptionId)

    expect(stripeSchedule(team.stripeSubscriptionId)?.status).toBe('canceled')
    expect(stripeSubscription(team.stripeSubscriptionId).status).toBe('canceled')
  })

  it('leaves a sync that was still pending with nothing to apply', async () => {
    const team = await activeSponsoredTeam()
    await extendSponsorship({
      organizationId: team.organizationId,
      endsAt: inDays(90),
      actor: admin,
    })
    await endSponsorship({ organizationId: team.organizationId, actor: admin })
    await runSync(team.subscriptionId)
    expect(stripeFake.subscriptions.update).not.toHaveBeenCalled()
  })
  it("moves the organization's workspaces to its owner once Stripe reports the end", async () => {
    const team = await activeSponsoredTeam()
    const projectId = generateId()
    const workspaceId = generateId()
    await db.insert(project).values({
      id: projectId,
      name: 'Team',
      ownerId: team.ownerId,
      organizationId: team.organizationId,
    })
    projectIds.push(projectId)
    await db.insert(workspace).values({
      id: workspaceId,
      projectId,
      name: 'Team workspace',
      ownerId: team.ownerId,
      billedAccountUserId: team.ownerId,
      organizationId: team.organizationId,
      workspaceMode: WORKSPACE_MODE.ORGANIZATION,
    })
    workspaceIds.push(workspaceId)

    await endSponsorship({ organizationId: team.organizationId, actor: admin })
    // Stripe's `subscription.deleted` reaches the Stripe plugin, which marks the row ended and
    // then runs the deletion handler, as for any ended organization plan.
    await db
      .update(subscription)
      .set({ status: 'canceled', endedAt: new Date() })
      .where(eq(subscription.id, team.subscriptionId))
    await handleSubscriptionDeleted(await readRow(team.subscriptionId), `evt_${generateId()}`)

    const [moved] = await db.select().from(workspace).where(eq(workspace.id, workspaceId))
    expect(moved).toMatchObject({ organizationId: null, billedAccountUserId: team.ownerId })
    expect(
      await getOrganizationSponsorship.execute({
        principal: asOwner(team.ownerId),
        input: { organizationId: team.organizationId },
      })
    ).toEqual({ sponsorship: null })
  })
})

describe('billing actions that would rewrite how a sponsorship ends', () => {
  it('refuses a self-serve cancel and restore', async () => {
    const team = await activeSponsoredTeam()
    for (const action of ['cancel-subscription', 'restore-subscription'] as const) {
      await expect(
        authorizeSubscriptionReference(team.ownerId, team.organizationId, action)
      ).rejects.toBeInstanceOf(APIError)
    }
  })

  it('refuses a period-end cancel from the admin dashboard', async () => {
    const team = await activeSponsoredTeam()
    await expect(
      requestDashboardSubscriptionCancellation({
        organizationId: team.organizationId,
        operationId: generateId(),
        timing: 'period_end',
        actor: admin,
      })
    ).rejects.toThrow('This subscription is sponsored')
  })

  it('refuses a period-end cancel from the admin API', async () => {
    const team = await activeSponsoredTeam()
    const response = await cancelSubscriptionRoute(
      adminRequest(`/api/v1/admin/subscriptions/${team.subscriptionId}?atPeriodEnd=true`, 'DELETE'),
      { params: Promise.resolve({ id: team.subscriptionId }) }
    )
    expect(response.status).toBe(400)
    expect(stripeSubscription(team.stripeSubscriptionId).cancel_at_period_end).toBe(false)
  })

  it('refuses the Stripe billing portal, which can cancel or change the plan', async () => {
    const team = await activeSponsoredTeam()
    authMockFns.mockGetSession.mockResolvedValueOnce({
      user: { id: team.ownerId },
      session: { id: `session-${team.ownerId}` },
    })
    const response = await billingPortalRoute(
      new NextRequest('http://localhost/api/billing/portal', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ context: 'organization', organizationId: team.organizationId }),
      }),
      createRouteContext({})
    )
    expect(response.status).toBe(403)
  })

  it("refuses the owner's personal billing portal once Stripe holds a sponsorship its issue has not recorded", async () => {
    const ownerId = await createUser()
    const issued = await issueSponsoredTeam({
      ownerUserId: ownerId,
      organizationName: 'Issuing Team',
      tier: 'pro',
      seats: 2,
      endsAt: inDays(30),
      requestedByEmail: 'admin-api',
      requestedByUserId: null,
    })
    organizationIds.push(issued.organizationId)
    // The issue creates the subscription on the owner's customer, then fails before recording it.
    stripeFake.subscriptions.retrieve.mockRejectedValueOnce(new Error('Stripe unavailable'))
    await expect(runIssueOperation(issued.operationId)).rejects.toThrow('Stripe unavailable')
    expect(stripeFake.state.subscriptions).toHaveLength(1)
    expect((await readRow(issued.subscriptionId)).stripeSubscriptionId).toBeNull()
    authMockFns.mockGetSession.mockResolvedValueOnce({
      user: { id: ownerId },
      session: { id: `session-${ownerId}` },
    })
    const response = await billingPortalRoute(
      new NextRequest('http://localhost/api/billing/portal', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ context: 'user' }),
      }),
      createRouteContext({})
    )
    expect(response.status).toBe(403)
  })

  it('refuses the personal billing portal of an owner with a customer from the moment the issue commits', async () => {
    const ownerId = await createUser()
    await db
      .update(user)
      .set({ stripeCustomerId: `cus_${generateId()}` })
      .where(eq(user.id, ownerId))
    const issued = await issueSponsoredTeam({
      ownerUserId: ownerId,
      organizationName: 'Committed Team',
      tier: 'pro',
      seats: 2,
      endsAt: inDays(30),
      requestedByEmail: 'admin-api',
      requestedByUserId: null,
    })
    organizationIds.push(issued.organizationId)
    authMockFns.mockGetSession.mockResolvedValueOnce({
      user: { id: ownerId },
      session: { id: `session-${ownerId}` },
    })
    const response = await billingPortalRoute(
      new NextRequest('http://localhost/api/billing/portal', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ context: 'user' }),
      }),
      createRouteContext({})
    )
    expect(response.status).toBe(403)
  })

  it("refuses the owner's personal billing portal, whose customer holds the sponsorship", async () => {
    const team = await activeSponsoredTeam()
    authMockFns.mockGetSession.mockResolvedValueOnce({
      user: { id: team.ownerId },
      session: { id: `session-${team.ownerId}` },
    })
    const response = await billingPortalRoute(
      new NextRequest('http://localhost/api/billing/portal', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ context: 'user' }),
      }),
      createRouteContext({})
    )
    expect(response.status).toBe(403)
  })

  it('dead-letters a period-end cancel synced onto a sponsored subscription and undoes it locally', async () => {
    const team = await activeSponsoredTeam()
    // A period-end cancel committed through the ordinary path (an older admin request, or a
    // member-billing change) reaches the outbox with its value recorded on the event.
    await db
      .update(subscription)
      .set({ cancelAtPeriodEnd: true })
      .where(eq(subscription.id, team.subscriptionId))
    await expect(syncPeriodEndCancel(team)).rejects.toMatchObject({
      name: 'OutboxPermanentError',
    })
    expect(stripeFake.subscriptions.update).not.toHaveBeenCalled()
    expect(stripeSubscription(team.stripeSubscriptionId).cancel_at).toBe(toSeconds(team.endsAt))
    expect((await readRow(team.subscriptionId)).cancelAtPeriodEnd).toBe(false)
  })

  it('treats the organization as unsponsored once the paid phase started', async () => {
    const team = await activeSponsoredTeam()
    await continueOnCard(team.ownerId, team.organizationId)
    await runSync(team.subscriptionId)
    await handleSponsorshipContinuationStarted(startPaidPhase(team.stripeSubscriptionId))
    for (const action of ['cancel-subscription', 'restore-subscription'] as const) {
      await expect(
        authorizeSubscriptionReference(team.ownerId, team.organizationId, action)
      ).resolves.not.toThrow()
    }
    expect(await selectLiveSponsorship(db, team.organizationId)).toBeNull()
  })
})
