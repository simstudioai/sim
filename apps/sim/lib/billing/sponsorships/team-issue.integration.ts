/**
 * Sponsored Team issue against real PostgreSQL, with Stripe replaced by an in-memory fake.
 *
 * Failure modes covered:
 * - the issue leaves no organization-referenced row, or lets a second subscription onto an
 *   organization that already has one, or issues to a user who does not own their organization;
 * - the Stripe step charges for the subscription (no 100% coupon, no end date, a card charge),
 *   omits the local row id so the Stripe plugin creates a second row, or never activates it;
 * - a retry after the Stripe create creates a second subscription;
 * - a sponsored organization is billed overage, can raise its own usage limit, grows its seats
 *   with membership, or admits members beyond the seats it was given;
 * - an Enterprise pilot pauses payment collection it does not have;
 * - an organization admin restores the sponsorship (clearing its end date) or checks out over it;
 * - an organization keeps a previous plan's higher usage limit under the sponsorship;
 * - a sponsorship is issued with fewer seats than the organization already fills;
 * - a member's personal Pro keeps renewing once the organization is sponsored;
 * - a sponsored Team's cap leaves out its prepaid credit, so a credit grant buys no usage, or an
 *   admin limit edit raises the cap past allowance plus credit;
 * - cycle close invoices a sponsored Team's usage past its allowance, never spends its credit on
 *   that usage (so the credit is spent again after the sponsorship), or leaves spent credit as
 *   headroom in the next period's limit;
 * - prepaid credit lowers the limit an admin can set for an Enterprise pilot, which bills nothing
 *   against it;
 * - an admin add or member transfer admits someone beyond a sponsored Team's seats;
 * - a sponsored Enterprise pilot lets members outgrow its seats as self-serve Enterprise does, or
 *   admits members into seats an admin is already removing;
 * - mid-run usage checks treat a sponsorship or a hard-capped Enterprise contract as a payer
 *   whose overage is billed, reusing cached admissions and continuing on an unreadable ledger;
 * - an admin add lands while a sponsorship is still being issued and outgrows its seats;
 * - the sponsored row becomes entitled (a Stripe webhook first, or activation interrupted)
 *   while the organization still holds a previous, higher usage limit;
 * - a late webhook for an ended sponsorship resets the limit of the plan that replaced it;
 * - an admin turns on self-serve for a sponsored Enterprise pilot;
 * - the Stripe plugin binds a Checkout to the row of a sponsorship still being issued, or a Stripe
 *   webhook that arrives before activation creates a second row or writes onto the owner's plan;
 * - an Enterprise pilot's first webhook records no sponsorship, or not the issue's end and seats.
 */

import { stripe as stripePlugin } from '@better-auth/stripe'
import { db } from '@sim/db'
import {
  adminServiceCredential,
  auditLog,
  invitation,
  invitationWorkspaceGrant,
  member,
  organization,
  outboxEvent,
  permissions,
  project,
  subscription,
  subscriptionSponsorship,
  usageLog,
  user,
  workspace,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { createRouteContext } from '@sim/testing/helpers/http'
import { createMockStripeEvent } from '@sim/testing/mocks/stripe.mock'
import { stripeBillingFake as stripeFake } from '@sim/testing/mocks/stripe-billing.mock'
import { generateId } from '@sim/utils/id'
import { type BetterAuthOptions, betterAuth } from 'better-auth'
import { and, eq, getTableColumns, gte, inArray, or, sql } from 'drizzle-orm'
import type Stripe from 'stripe'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/identity-lock'
import { env } from '@/lib/core/config/env'

const { restoreEnvironment } = vi.hoisted(() => {
  const fixture: Record<string, string> = {
    STRIPE_PRICE_TEAM_25_MO: 'price_team_pro_tier_month',
    STRIPE_PRICE_TEAM_100_MO: 'price_team_max_tier_month',
    ADMIN_API_KEY: 'sponsored-integration-admin-key',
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

// Sponsorship issuance is behind the `sponsored-subscriptions` flag, which these suites exercise.
const previousSponsoredSubscriptions = env.SPONSORED_SUBSCRIPTIONS
Object.assign(env, { SPONSORED_SUBSCRIPTIONS: true })

vi.mock('@/lib/billing/stripe-client', async () => {
  const { stripeBillingFake } = await import('@sim/testing/mocks/stripe-billing.mock')
  return { requireStripeClient: () => stripeBillingFake, getStripeClient: () => stripeBillingFake }
})
// Seat caps and overage are enforced only where billing runs.
vi.mock('@/lib/core/config/env-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/env-flags')>()),
  isBillingEnabled: true,
}))
// The plan-switch route reads its caller from the session; everything past that is real.
const { sessionUser } = vi.hoisted(() => ({ sessionUser: { id: null as string | null } }))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => (sessionUser.id ? { user: { id: sessionUser.id } } : null),
}))

import { APIError } from 'better-auth/api'
import { NextRequest } from 'next/server'
import { issueAdminCredential } from '@/lib/admin/credentials/application'
import {
  grantDashboardOrganizationBalance,
  updateDashboardEnterpriseSeats,
  updateDashboardEnterpriseSelfServe,
  updateDashboardOrganizationLimits,
} from '@/lib/admin/dashboard'
import {
  processAdminMemberOperation,
  startAdminMemberOperation,
} from '@/lib/admin/member-operation'
import { createSimAuthAdapter } from '@/lib/auth/sim-auth-adapter'
import { getOrganizationBillingSummary } from '@/lib/billing/application/organization-billing/get-organization-billing-summary'
import { authorizeSubscriptionReference } from '@/lib/billing/authorization'
import {
  assertBillingAttributionSnapshot,
  resolveOrganizationBillingAttribution,
  serializeBillingAttributionHeader,
} from '@/lib/billing/core/attribution'
import { calculateSubscriptionOverage } from '@/lib/billing/core/billing'
import { runCapEnforcement } from '@/lib/billing/core/mid-run-usage'
import { updateOrganizationUsageLimit } from '@/lib/billing/core/organization'
import { ensureUserStatsExists, getOrgUsageLimit } from '@/lib/billing/core/usage'
import { addCredits } from '@/lib/billing/credits/balance'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'
import { setUsageLimitForCredits } from '@/lib/billing/credits/purchase'
import { closeElapsedBillingPeriod } from '@/lib/billing/cycle-close'
import {
  ENTERPRISE_METADATA_SYNC_EVENT_TYPE,
  ENTERPRISE_PROVISION_EVENT_TYPE,
} from '@/lib/billing/enterprise-outbox-events'
import {
  enterpriseIssuanceOutboxHandlers,
  issueEnterpriseProvisioning,
} from '@/lib/billing/enterprise-provisioning'
import {
  getIssuanceSeatRequirement,
  IssuedSubscriptionError,
} from '@/lib/billing/issued-subscriptions'
import {
  ensureOrganizationForTeamSubscriptionTx,
  syncSubscriptionUsageLimits,
} from '@/lib/billing/organization'
import { transferUserBetweenOrganizations } from '@/lib/billing/organizations/membership'
import { reconcileOrganizationSeats } from '@/lib/billing/organizations/seats'
import { getPlanWeeklyRefreshDollars, isEnterprise } from '@/lib/billing/plan-helpers'
import { getPlans } from '@/lib/billing/plans'
import { issueSponsorship } from '@/lib/billing/sponsorships/application'
import { SPONSORED_TEAM_ISSUE_EVENT_TYPE } from '@/lib/billing/sponsorships/constants'
import {
  issueSponsoredTeam,
  issueSponsoredTeamInStripe,
} from '@/lib/billing/sponsorships/team-issue'
import {
  applySponsoredTeamLimitTx,
  measureSponsoredTeamOwed,
} from '@/lib/billing/sponsorships/team-limit'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import { getOrgIncludedUsageDollars } from '@/lib/billing/subscriptions/utils'
import { validateSeatAvailability } from '@/lib/billing/validation/seat-management'
import { handleManualEnterpriseSubscription } from '@/lib/billing/webhooks/enterprise'
import { handleInvoicePaymentSucceeded } from '@/lib/billing/webhooks/invoices'
import { handleSubscriptionDeleted } from '@/lib/billing/webhooks/subscription'
import { getRedisClient } from '@/lib/core/config/redis'
import type { DbTransaction } from '@/lib/db/types'
import { POST as switchPlanRoute } from '@/app/api/billing/switch-plan/route'
import { POST as ISSUE_CREDITS } from '@/app/api/v1/admin/credits/route'
import { POST as ISSUE_SPONSORSHIP } from '@/app/api/v1/admin/dashboard/sponsored-organizations/route'
import { POST as addOrganizationMemberRoute } from '@/app/api/v1/admin/organizations/[id]/members/route'

const DAY_MS = 86_400_000
const testStartedAt = new Date()
const userIds: string[] = []
const organizationIds: string[] = []
const adminCredentialIds: string[] = []
const workspaceIds: string[] = []
const projectIds: string[] = []

async function createUser(): Promise<string> {
  const id = `sponsored-${generateId()}`
  const now = new Date()
  await db.insert(user).values({
    id,
    name: 'Sponsored Test',
    email: `${id}@sponsored.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  userIds.push(id)
  return id
}

async function createOrganizationWith(ownerId: string, memberIds: string[] = []) {
  const id = `sponsored-org-${generateId()}`
  await db.insert(organization).values({
    id,
    name: 'Sponsored Org',
    slug: id,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  organizationIds.push(id)
  for (const [index, userId] of [ownerId, ...memberIds].entries()) {
    await db.insert(member).values({
      id: generateId(),
      userId,
      organizationId: id,
      role: index === 0 ? 'owner' : 'member',
      createdAt: new Date(),
    })
  }
  return id
}

function inDays(days: number): string {
  // On a whole second, as Stripe and the sponsorship table keep dates.
  return new Date(Math.floor((Date.now() + days * DAY_MS) / 1000) * 1000).toISOString()
}

async function issue(
  ownerUserId: string,
  seats = 3,
  selection: Pick<Parameters<typeof issueSponsoredTeam>[0], 'workspaceIds' | 'invitations'> = {}
) {
  const result = await issueSponsoredTeam({
    ownerUserId,
    organizationName: 'Hackathon Team',
    tier: 'pro',
    seats,
    endsAt: inDays(60),
    ...selection,
    requestedByEmail: 'admin-api',
    requestedByUserId: null,
  })
  organizationIds.push(result.organizationId)
  return result
}

/** Sponsored Team issues enqueued, and organizations joined, for this owner. */
async function sponsorshipIssuesFor(ownerUserId: string): Promise<number> {
  const enqueued = await db
    .select({ id: outboxEvent.id })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, SPONSORED_TEAM_ISSUE_EVENT_TYPE),
        sql`${outboxEvent.payload}->>'ownerUserId' = ${ownerUserId}`
      )
    )
  const memberships = await db
    .select({ id: member.id })
    .from(member)
    .where(eq(member.userId, ownerUserId))
  return enqueued.length + memberships.length
}

/** Issues through the real Admin route, as the dashboard would. */
function issueOverHttp({ email, body }: { email: string; body: Record<string, unknown> }) {
  return ISSUE_SPONSORSHIP(
    new NextRequest('http://localhost/api/v1/admin/dashboard/sponsored-organizations', {
      method: 'POST',
      headers: {
        'x-admin-key': 'sponsored-integration-admin-key',
        'x-admin-email': email,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    })
  )
}

/** Runs the issue operation as the outbox worker would, checkpointing into the stored event. */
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

/** Follow-up events an issue operation scheduled, in the order the worker would deliver them. */
async function readSetupEvents(operationId: string) {
  return db
    .select()
    .from(outboxEvent)
    .where(sql`${outboxEvent.payload} ->> 'provisioningOperationId' = ${operationId}`)
    .orderBy(sql`coalesce((${outboxEvent.payload} ->> 'sequence')::integer, 0)`)
}

/** Runs an Enterprise issue's Stripe step, as the outbox worker would. */
async function runEnterpriseProvision(operationId: string) {
  const [event] = await db.select().from(outboxEvent).where(eq(outboxEvent.id, operationId))
  if (!event) throw new Error('Enterprise issue operation not enqueued')
  let payload = event.payload as Record<string, unknown>
  await enterpriseIssuanceOutboxHandlers[ENTERPRISE_PROVISION_EVENT_TYPE](payload, {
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

/** Delivers the issue's workspace moves, then its member billing, as the outbox worker would. */
async function runSetup(operationId: string) {
  const events = await readSetupEvents(operationId)
  const order = ['enterprise.move-workspace', 'enterprise.reconcile-members']
  for (const eventType of order) {
    for (const event of events.filter((row) => row.eventType === eventType)) {
      const handler =
        enterpriseIssuanceOutboxHandlers[eventType as keyof typeof enterpriseIssuanceOutboxHandlers]
      let payload = event.payload as Record<string, unknown>
      await handler(payload, {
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
      await db
        .update(outboxEvent)
        .set({ status: 'completed', processedAt: new Date() })
        .where(eq(outboxEvent.id, event.id))
    }
  }
}

async function readWorkspaceOrganization(workspaceId: string): Promise<string | null> {
  const [row] = await db
    .select({ organizationId: workspace.organizationId })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
  return row?.organizationId ?? null
}

/** Records the sponsorship the webhook records for an Enterprise pilot a test inserts directly. */
async function insertPilotSponsorship(
  subscriptionId: string,
  organizationId: string,
  seats: number
) {
  const endsAt = new Date(inDays(90))
  await db.insert(subscriptionSponsorship).values({
    subscriptionId,
    organizationId,
    kind: 'enterprise',
    seats,
    endsAt,
    originalEndsAt: endsAt,
  })
}

async function readSubscription(id: string) {
  const [row] = await db
    .select({ ...getTableColumns(subscription), sponsorship: subscriptionSponsorship })
    .from(subscription)
    .leftJoin(subscriptionSponsorship, eq(subscriptionSponsorship.subscriptionId, subscription.id))
    .where(eq(subscription.id, id))
  if (!row) throw new Error('subscription row missing')
  return row
}

async function readOrganizationUsageLimit(organizationId: string): Promise<number> {
  const [row] = await db
    .select({ orgUsageLimit: organization.orgUsageLimit })
    .from(organization)
    .where(eq(organization.id, organizationId))
  return Number(row?.orgUsageLimit)
}

async function isMemberOf(userId: string, organizationId: string): Promise<boolean> {
  const rows = await db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.userId, userId), eq(member.organizationId, organizationId)))
  return rows.length > 0
}

/** A sponsored Team whose only seat its owner fills, so any further member is beyond the cap. */
async function fullSponsoredTeam() {
  const ownerId = await createUser()
  const result = await issue(ownerId, 1)
  await runIssueOperation(result.operationId)
  return { ownerId, ...result }
}

function addMemberAsAdmin(organizationId: string, userId: string) {
  return addOrganizationMemberRoute(
    new NextRequest(`http://localhost/api/v1/admin/organizations/${organizationId}/members`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-admin-key': 'sponsored-integration-admin-key',
      },
      body: JSON.stringify({ userId, role: 'member' }),
    }),
    { params: Promise.resolve({ id: organizationId }) }
  )
}

/** How mid-run checks enforce the organization payer's cap, before and after the wire. */
async function midRunCapEnforcement(ownerId: string, organizationId: string) {
  const attribution = await resolveOrganizationBillingAttribution({
    actorUserId: ownerId,
    organizationId,
  })
  const carried = assertBillingAttributionSnapshot(
    JSON.parse(decodeURIComponent(serializeBillingAttributionHeader(attribution)))
  )
  return [runCapEnforcement(attribution), runCapEnforcement(carried)]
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
    // Activation and member billing enqueue their own follow-up events; only this suite's are
    // removed, by the organizations, users and subscriptions their payloads name.
    const ownedIds = [...organizationIds, ...userIds]
    if (ownedIds.length > 0) {
      await db
        .delete(outboxEvent)
        .where(
          and(
            gte(outboxEvent.createdAt, testStartedAt),
            sql`${outboxEvent.payload}::text ~ ${ownedIds.join('|')}`
          )
        )
    }
    // Audit rows this suite's issues, credits and lifecycle changes wrote, by the organizations
    // and users they name as resource, actor or organization.
    if (ownedIds.length > 0) {
      await db
        .delete(auditLog)
        .where(
          or(
            inArray(auditLog.resourceId, ownedIds),
            userIds.length > 0 ? inArray(auditLog.actorId, userIds) : undefined,
            organizationIds.length > 0
              ? inArray(sql`${auditLog.metadata} ->> 'organizationId'`, organizationIds)
              : undefined
          )
        )
    }
    if (adminCredentialIds.length > 0) {
      await db.delete(auditLog).where(inArray(auditLog.resourceId, adminCredentialIds))
      await db
        .delete(adminServiceCredential)
        .where(inArray(adminServiceCredential.id, adminCredentialIds))
    }
    if (userIds.length > 0) {
      await db.delete(subscription).where(inArray(subscription.referenceId, userIds))
      await db.delete(user).where(inArray(user.id, userIds))
    }
  } finally {
    restoreEnvironment()
    Object.assign(env, { SPONSORED_SUBSCRIPTIONS: previousSponsoredSubscriptions })
  }
})

/** A credit purchase as Stripe reports it paid, through the real invoice webhook. */
async function purchaseCredit(organizationId: string, amountDollars: number) {
  await handleInvoicePaymentSucceeded(
    createMockStripeEvent(
      'invoice.payment_succeeded',
      {
        id: `in_${generateId()}`,
        object: 'invoice',
        metadata: {
          type: 'credit_purchase',
          entityType: 'organization',
          entityId: organizationId,
          amountDollars: String(amountDollars),
        },
      },
      { id: `evt_${generateId()}` }
    )
  )
}

describe('issuing a sponsored Team', () => {
  it('retries rather than completes when Stripe reports the new sponsorship as not yet usable', async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    stripeFake.subscriptions.retrieve.mockImplementationOnce(async (id: string) => {
      const found = stripeFake.state.subscriptions.find((sub) => sub.id === id)
      if (!found) throw new Error(`No such subscription: ${id}`)
      return { ...found, status: 'past_due' }
    })

    await expect(runIssueOperation(result.operationId)).rejects.toThrow()
    await runIssueOperation(result.operationId)

    expect((await readSubscription(result.subscriptionId)).status).toBe('active')
    expect(stripeFake.subscriptions.create).toHaveBeenCalledTimes(1)
  })

  it('creates the organization and an unentitled organization-referenced row with its operation', async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)

    const [ownerMembership] = await db.select().from(member).where(eq(member.userId, ownerId))
    expect(ownerMembership).toMatchObject({ organizationId: result.organizationId, role: 'owner' })

    const row = await readSubscription(result.subscriptionId)
    expect(row).toMatchObject({
      plan: 'team_6000',
      referenceId: result.organizationId,
      status: 'issuing',
      seats: 3,
    })
    expect(row.metadata).toMatchObject({ sponsorshipOperationId: result.operationId })
    expect(row.sponsorship).toMatchObject({
      organizationId: result.organizationId,
      kind: 'team',
      endsAt: new Date(result.endsAt),
      originalEndsAt: new Date(result.endsAt),
      revision: 0,
      continuedAt: null,
    })

    const [event] = await db
      .select()
      .from(outboxEvent)
      .where(eq(outboxEvent.id, result.operationId))
    expect(event?.eventType).toBe(SPONSORED_TEAM_ISSUE_EVENT_TYPE)
    expect(stripeFake.subscriptions.create).not.toHaveBeenCalled()
  })

  it('refuses a second subscription on the same organization', async () => {
    const ownerId = await createUser()
    await issue(ownerId)
    await expect(issue(ownerId)).rejects.toThrow('Organization already has a subscription')
  })

  it('refuses a user who belongs to an organization without owning it', async () => {
    const ownerId = await createUser()
    const memberId = await createUser()
    await createOrganizationWith(ownerId, [memberId])
    await expect(issue(memberId)).rejects.toBeInstanceOf(IssuedSubscriptionError)
  })

  it('issues to an existing free organization the user owns', async () => {
    const ownerId = await createUser()
    const organizationId = await createOrganizationWith(ownerId)
    const result = await issue(ownerId)
    expect(result.organizationId).toBe(organizationId)
  })

  it('refuses seats outside 1 to 500 and an end date in the past', async () => {
    const ownerId = await createUser()
    await expect(issue(ownerId, 0)).rejects.toBeInstanceOf(IssuedSubscriptionError)
    await expect(issue(ownerId, 501)).rejects.toBeInstanceOf(IssuedSubscriptionError)
    await expect(
      issueSponsoredTeam({
        ownerUserId: ownerId,
        tier: 'max',
        seats: 2,
        endsAt: inDays(-1),
        requestedByEmail: 'admin-api',
        requestedByUserId: null,
      })
    ).rejects.toBeInstanceOf(IssuedSubscriptionError)
  })
})

describe('the issue operation', () => {
  it('creates a fully discounted, ending, invoiced Stripe subscription and activates the row', async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId, 4)
    await runIssueOperation(result.operationId)

    expect(stripeFake.subscriptions.create).toHaveBeenCalledTimes(1)
    expect(stripeFake.subscriptions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [{ price: 'price_team_pro_tier_month', quantity: 4 }],
        discounts: [{ coupon: 'sim_sponsorship_100' }],
        cancel_at: Math.floor(new Date(result.endsAt).getTime() / 1000),
        collection_method: 'send_invoice',
        metadata: expect.objectContaining({
          subscriptionId: result.subscriptionId,
          referenceId: result.organizationId,
          sponsored: 'true',
          sponsorshipOperationId: result.operationId,
        }),
      }),
      { idempotencyKey: `sponsored-team:${result.operationId}:subscription` }
    )
    expect(stripeFake.state.coupon).toMatchObject({ percent_off: 100, duration: 'forever' })

    const row = await readSubscription(result.subscriptionId)
    const [created] = stripeFake.state.subscriptions
    expect(row).toMatchObject({
      status: 'active',
      stripeSubscriptionId: created?.id,
      stripeCustomerId: created?.customer,
      seats: 4,
      billingInterval: 'month',
    })
    expect(row.cancelAt?.getTime()).toBe(
      Math.floor(new Date(result.endsAt).getTime() / 1000) * 1000
    )
    const [owner] = await db.select().from(user).where(eq(user.id, ownerId))
    expect(owner?.stripeCustomerId).toBe(stripeFake.state.customers[0]?.id)
    const [org] = await db
      .select({ orgUsageLimit: organization.orgUsageLimit })
      .from(organization)
      .where(eq(organization.id, result.organizationId))
    expect(Number(org?.orgUsageLimit)).toBeGreaterThan(0)
  })

  it('converges on one Stripe subscription when it runs again after creating one', async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    await runIssueOperation(result.operationId)
    await runIssueOperation(result.operationId)

    expect(stripeFake.subscriptions.create).toHaveBeenCalledTimes(1)
    expect(stripeFake.customers.create).toHaveBeenCalledTimes(1)
    expect(stripeFake.state.subscriptions).toHaveLength(1)
  })

  it('does not activate a recovered subscription once the issue no longer holds', async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    // The first attempt creates the Stripe subscription, then fails before activating it.
    stripeFake.subscriptions.retrieve.mockRejectedValueOnce(new Error('Stripe unavailable'))
    await expect(runIssueOperation(result.operationId)).rejects.toThrow('Stripe unavailable')
    expect(stripeFake.state.subscriptions).toHaveLength(1)
    // Meanwhile the organization's owner changed.
    await db
      .update(member)
      .set({ role: 'admin' })
      .where(and(eq(member.organizationId, result.organizationId), eq(member.userId, ownerId)))

    await expect(runIssueOperation(result.operationId)).rejects.toThrow(
      'The organization owner changed'
    )

    expect(stripeFake.subscriptions.create).toHaveBeenCalledTimes(1)
    expect((await readSubscription(result.subscriptionId)).status).toBe('issuing')
  })

  it('recovers a subscription whose checkpoint was lost instead of creating another', async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    await runIssueOperation(result.operationId)
    // Return the operation to the state a crash between the Stripe create and its checkpoint
    // leaves: no checkpoints, and the local row unbound, as the `incomplete` row an older release
    // recorded at issue, which a deploy can leave mid-issue.
    await db
      .update(outboxEvent)
      .set({
        payload: {
          ...((await db.select().from(outboxEvent).where(eq(outboxEvent.id, result.operationId)))[0]
            ?.payload as Record<string, unknown>),
          stripeProgress: {},
        },
      })
      .where(eq(outboxEvent.id, result.operationId))
    await db
      .update(subscription)
      .set({ status: 'incomplete', stripeSubscriptionId: null })
      .where(eq(subscription.id, result.subscriptionId))

    await runIssueOperation(result.operationId)
    expect(stripeFake.subscriptions.create).toHaveBeenCalledTimes(1)
    const row = await readSubscription(result.subscriptionId)
    expect(row.status).toBe('active')
    expect(row.stripeSubscriptionId).toBe(stripeFake.state.subscriptions[0]?.id)
  })
})

describe('a sponsored organization', () => {
  async function issuedAndActive(seats: number) {
    const ownerId = await createUser()
    const result = await issue(ownerId, seats)
    await runIssueOperation(result.operationId)
    return { ownerId, ...result }
  }

  it('is never billed overage', async () => {
    const issued = await issuedAndActive(2)
    const row = await readSubscription(issued.subscriptionId)
    if (!row.periodStart || !row.periodEnd) throw new Error('period missing')
    await db.insert(usageLog).values({
      id: generateId(),
      userId: issued.ownerId,
      category: 'model',
      source: 'workflow',
      description: 'sponsored overage test',
      cost: '5000',
      billingEntityType: 'organization',
      billingEntityId: issued.organizationId,
      billingPeriodStart: row.periodStart,
      billingPeriodEnd: row.periodEnd,
      createdAt: new Date(row.periodStart.getTime() + 1000),
    })
    expect(await calculateSubscriptionOverage(row)).toBe(0)
  })

  it('cannot change its own usage limit', async () => {
    const issued = await issuedAndActive(2)
    const result = await updateOrganizationUsageLimit(issued.organizationId, 10_000)
    expect(result).toEqual({
      success: false,
      error: 'Sponsored plans have fixed usage limits that cannot be changed',
    })
  })

  it('keeps the seats it was given as membership changes', async () => {
    const issued = await issuedAndActive(3)
    const reconciled = await reconcileOrganizationSeats({
      organizationId: issued.organizationId,
      reason: 'member-added',
    })
    // Membership-driven seats would drop to the one member here.
    expect(reconciled).toMatchObject({ changed: false, seats: 3 })
    expect((await readSubscription(issued.subscriptionId)).seats).toBe(3)
  })

  it('restores the seats it was given when the row drifted below them', async () => {
    const issued = await issuedAndActive(3)
    // An older release reconciled the row to its one member.
    await db
      .update(subscription)
      .set({ seats: 1 })
      .where(eq(subscription.id, issued.subscriptionId))

    const reconciled = await reconcileOrganizationSeats({
      organizationId: issued.organizationId,
      reason: 'member-added',
    })

    expect(reconciled).toMatchObject({ changed: true, previousSeats: 1, seats: 3 })
    expect(reconciled.outboxEventId).toBeDefined()
    expect((await readSubscription(issued.subscriptionId)).seats).toBe(3)
  })

  it('is judged strictly by mid-run usage checks, before and after crossing the wire', async () => {
    const issued = await issuedAndActive(2)
    expect(await midRunCapEnforcement(issued.ownerId, issued.organizationId)).toEqual([
      'strict',
      'strict',
    ])
  })

  it('admits members only up to its seats', async () => {
    const issued = await issuedAndActive(3)
    expect((await validateSeatAvailability(issued.organizationId, 2)).canInvite).toBe(true)
    expect((await validateSeatAvailability(issued.organizationId, 3)).canInvite).toBe(false)
  })
})

describe('self-service changes to a sponsorship', () => {
  it('refuses a restore, which would clear the end date', async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    await runIssueOperation(result.operationId)
    await expect(
      authorizeSubscriptionReference(ownerId, result.organizationId, 'restore-subscription')
    ).rejects.toBeInstanceOf(APIError)
  })

  it('refuses a checkout while the sponsorship is still being issued', async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    await expect(
      authorizeSubscriptionReference(
        ownerId,
        result.organizationId,
        'upgrade-subscription',
        'team_6000'
      )
    ).rejects.toBeInstanceOf(APIError)
  })
})

describe('sponsoring an existing organization', () => {
  it('caps usage at the sponsored allowance, dropping the higher limit a previous plan left', async () => {
    const ownerId = await createUser()
    const organizationId = await createOrganizationWith(ownerId)
    await db
      .update(organization)
      .set({ orgUsageLimit: '99999' })
      .where(eq(organization.id, organizationId))

    const result = await issue(ownerId, 2)
    await runIssueOperation(result.operationId)

    const row = await readSubscription(result.subscriptionId)
    const [org] = await db
      .select({ orgUsageLimit: organization.orgUsageLimit })
      .from(organization)
      .where(eq(organization.id, organizationId))
    expect(Number(org?.orgUsageLimit)).toBeCloseTo(getOrgIncludedUsageDollars(row), 6)
  })

  it('holds the sponsored cap even if the row is entitled before activation runs', async () => {
    const ownerId = await createUser()
    const organizationId = await createOrganizationWith(ownerId)
    await db
      .update(organization)
      .set({ orgUsageLimit: '99999', creditBalance: '500' })
      .where(eq(organization.id, organizationId))

    const result = await issue(ownerId, 2)
    // A Stripe webhook entitles the row; the issue operation never gets to activate it.
    await db
      .update(subscription)
      .set({
        status: 'active',
        periodStart: new Date(Date.now() - DAY_MS),
        periodEnd: new Date(Date.now() + 29 * DAY_MS),
      })
      .where(eq(subscription.id, result.subscriptionId))
    const row = await readSubscription(result.subscriptionId)

    const { limit } = await getOrgUsageLimit(organizationId, row)
    expect(limit).toBeCloseTo(getOrgIncludedUsageDollars(row) + 500, 6)
  })

  it("leaves a replacement plan's limit alone when an ended sponsorship's webhook arrives late", async () => {
    const issued = await (async () => {
      const ownerId = await createUser()
      const result = await issue(ownerId, 2)
      await runIssueOperation(result.operationId)
      return result
    })()
    await db
      .update(subscription)
      .set({ status: 'canceled', endedAt: new Date() })
      .where(eq(subscription.id, issued.subscriptionId))
    await db.insert(subscription).values({
      id: generateId(),
      plan: 'team_25000',
      referenceId: issued.organizationId,
      status: 'active',
      seats: 2,
      stripeCustomerId: `cus_${generateId()}`,
      stripeSubscriptionId: `sub_replacement_${generateId()}`,
      periodStart: new Date(Date.now() - DAY_MS),
      periodEnd: new Date(Date.now() + 29 * DAY_MS),
    })
    await db
      .update(organization)
      .set({ orgUsageLimit: '99999' })
      .where(eq(organization.id, issued.organizationId))

    await syncSubscriptionUsageLimits(await readSubscription(issued.subscriptionId))

    expect(await readOrganizationUsageLimit(issued.organizationId)).toBe(99999)
  })

  it('refuses fewer seats than the organization already fills', async () => {
    const ownerId = await createUser()
    const memberIds = [await createUser(), await createUser()]
    await createOrganizationWith(ownerId, memberIds)

    await expect(issue(ownerId, 2)).rejects.toThrow('sponsor at least 3 seats')
    await expect(issue(ownerId, 3)).resolves.toMatchObject({ seats: 3 })
  })

  it('counts prepaid credit in the sponsored cap, at issue and when credit is added', async () => {
    const ownerId = await createUser()
    const organizationId = await createOrganizationWith(ownerId)
    await db
      .update(organization)
      .set({ creditBalance: '500' })
      .where(eq(organization.id, organizationId))

    const result = await issue(ownerId, 2)
    await runIssueOperation(result.operationId)
    const row = await readSubscription(result.subscriptionId)
    const allowance = getOrgIncludedUsageDollars(row)
    expect(await readOrganizationUsageLimit(organizationId)).toBeCloseTo(allowance + 500, 6)

    await purchaseCredit(organizationId, 300)
    expect(await readOrganizationUsageLimit(organizationId)).toBeCloseTo(allowance + 800, 6)
  })

  it("stops a member's personal Pro from renewing once the sponsorship is active", async () => {
    const ownerId = await createUser()
    const memberId = await createUser()
    await createOrganizationWith(ownerId, [memberId])
    const personalProId = generateId()
    await db.insert(subscription).values({
      id: personalProId,
      plan: 'pro_6000',
      referenceId: memberId,
      status: 'active',
      stripeCustomerId: `cus_${generateId()}`,
      stripeSubscriptionId: `sub_personal_${generateId()}`,
      periodStart: new Date(Date.now() - DAY_MS),
      periodEnd: new Date(Date.now() + 29 * DAY_MS),
      cancelAtPeriodEnd: false,
    })

    const result = await issue(ownerId, 2)
    await runIssueOperation(result.operationId)
    await runSetup(result.operationId)

    expect((await readSubscription(personalProId)).cancelAtPeriodEnd).toBe(true)
  })
})

describe('admin paths into a sponsored Team', () => {
  it('refuses an admin add beyond its seats', async () => {
    const team = await fullSponsoredTeam()
    const newcomerId = await createUser()
    const response = await addMemberAsAdmin(team.organizationId, newcomerId)
    expect(response.status).toBe(400)
    expect(await isMemberOf(newcomerId, team.organizationId)).toBe(false)
  })

  it('refuses an admin add while the sponsorship is still being issued', async () => {
    const ownerId = await createUser()
    const pending = await issue(ownerId, 1)
    const newcomerId = await createUser()
    const response = await addMemberAsAdmin(pending.organizationId, newcomerId)
    expect(response.status).toBe(400)
    expect(await isMemberOf(newcomerId, pending.organizationId)).toBe(false)
  })

  it('refuses an admin member operation beyond its seats', async () => {
    const team = await fullSponsoredTeam()
    const newcomerId = await createUser()
    const operationId = generateId()
    await startAdminMemberOperation(
      operationId,
      team.organizationId,
      { userId: newcomerId, role: 'member' },
      { id: null, name: 'admin-api', email: null }
    )
    const [event] = await db.select().from(outboxEvent).where(eq(outboxEvent.id, operationId))
    if (!event) throw new Error('member operation not enqueued')
    await expect(
      processAdminMemberOperation(event.payload, {
        eventId: event.id,
        eventType: event.eventType,
        attempts: 0,
        maxAttempts: 10,
        signal: new AbortController().signal,
        checkpointPayload: async () => {},
      })
    ).rejects.toThrow('No available organization seats')
    expect(await isMemberOf(newcomerId, team.organizationId)).toBe(false)
  })

  it('refuses a transfer in beyond its seats', async () => {
    const team = await fullSponsoredTeam()
    const sourceOwnerId = await createUser()
    const moverId = await createUser()
    const sourceOrganizationId = await createOrganizationWith(sourceOwnerId, [moverId])

    const result = await transferUserBetweenOrganizations({
      userId: moverId,
      sourceOrganizationId,
      destinationOrganizationId: team.organizationId,
      role: 'member',
      actor: { type: 'system', name: 'Test' },
    })
    expect(result.success).toBe(false)
    expect(await isMemberOf(moverId, team.organizationId)).toBe(false)
    expect(await isMemberOf(moverId, sourceOrganizationId)).toBe(true)
  })
})

describe('an Enterprise pilot', () => {
  it('sets its usage limit without reserving the prepaid balance', async () => {
    const ownerId = await createUser()
    const organizationId = await createOrganizationWith(ownerId)
    await db
      .update(organization)
      .set({ creditBalance: '500' })
      .where(eq(organization.id, organizationId))
    const view = await issueEnterpriseProvisioning({
      ownerUserId: ownerId,
      invoiceAmountUsd: 1000,
      seats: 5,
      usageLimitCredits: 1000,
      sponsorshipEndsAt: inDays(90),
      requestedByEmail: 'admin-api',
      requestedByUserId: null,
    })
    expect(view.usageLimitCredits).toBe(1000)
  })

  it('refuses to create the Stripe subscription once the issue owner no longer owns the organization', async () => {
    const ownerId = await createUser()
    const newOwnerId = await createUser()
    const organizationId = await createOrganizationWith(ownerId)
    const view = await issueEnterpriseProvisioning({
      ownerUserId: ownerId,
      invoiceAmountUsd: 1000,
      seats: 5,
      usageLimitCredits: 1000,
      sponsorshipEndsAt: inDays(90),
      requestedByEmail: 'admin-api',
      requestedByUserId: null,
    })
    // Ownership moves after the handler's first owner read, while it prepares the Stripe price.
    stripeFake.prices.retrieve.mockImplementationOnce(async (id: string) => {
      await db
        .update(member)
        .set({ role: 'admin' })
        .where(and(eq(member.organizationId, organizationId), eq(member.userId, ownerId)))
      await db.insert(member).values({
        id: generateId(),
        userId: newOwnerId,
        organizationId,
        role: 'owner',
        createdAt: new Date(),
      })
      const found = stripeFake.state.prices.find((price) => price.id === id)
      if (!found) throw new Error(`No such price: ${id}`)
      return found
    })

    await expect(runEnterpriseProvision(view.id)).rejects.toThrow('organization owner changed')
    expect(stripeFake.subscriptions.create).not.toHaveBeenCalled()
  })

  it('keeps its seats a cap even when its terms are self-serve', async () => {
    const ownerId = await createUser()
    const organizationId = await createOrganizationWith(ownerId)
    const pilotSubscriptionId = generateId()
    await db.insert(subscription).values({
      id: pilotSubscriptionId,
      plan: 'enterprise',
      referenceId: organizationId,
      status: 'active',
      seats: 1,
      stripeCustomerId: `cus_${generateId()}`,
      stripeSubscriptionId: `sub_pilot_${generateId()}`,
      periodStart: new Date(Date.now() - DAY_MS),
      periodEnd: new Date(Date.now() + 29 * DAY_MS),
      metadata: {
        plan: 'enterprise',
        referenceId: organizationId,
        seats: '1',
        invoiceAmountCents: '100000',
        selfServe: 'true',
        seatPriceCents: '2500',
        sponsored: 'true',
      },
    })
    await insertPilotSponsorship(pilotSubscriptionId, organizationId, 1)
    expect((await validateSeatAvailability(organizationId, 1)).canInvite).toBe(false)
  })

  it('caps seats at a pending seat reduction before Stripe applies it', async () => {
    const ownerId = await createUser()
    const organizationId = await createOrganizationWith(ownerId)
    const subscriptionId = generateId()
    const terms = {
      plan: 'enterprise',
      referenceId: organizationId,
      invoiceAmountCents: '100000',
      sponsored: 'true',
    }
    await db.insert(subscription).values({
      id: subscriptionId,
      plan: 'enterprise',
      referenceId: organizationId,
      status: 'active',
      seats: 3,
      stripeCustomerId: `cus_${generateId()}`,
      stripeSubscriptionId: `sub_pilot_${generateId()}`,
      periodStart: new Date(Date.now() - DAY_MS),
      periodEnd: new Date(Date.now() + 29 * DAY_MS),
      metadata: { ...terms, seats: '3' },
    })
    await insertPilotSponsorship(subscriptionId, organizationId, 3)
    // The reduction is recorded on the sponsorship at once; its contract metadata reaches Stripe
    // later, and the cap never waits for it.
    await updateDashboardEnterpriseSeats(organizationId, 1, {
      id: null,
      name: 'admin-api',
      email: null,
    })
    expect((await validateSeatAvailability(organizationId, 1)).canInvite).toBe(false)
  })

  it('leaves a hard-capped Enterprise contract to admission mid-run, like a paid Team and unlike a sponsorship', async () => {
    async function organizationOn(plan: string) {
      const ownerId = await createUser()
      const organizationId = await createOrganizationWith(ownerId)
      await db.insert(subscription).values({
        id: generateId(),
        plan,
        referenceId: organizationId,
        status: 'active',
        seats: 5,
        stripeCustomerId: `cus_${generateId()}`,
        stripeSubscriptionId: `sub_${plan}_${generateId()}`,
        periodStart: new Date(Date.now() - DAY_MS),
        periodEnd: new Date(Date.now() + 29 * DAY_MS),
        ...(plan === 'enterprise'
          ? {
              metadata: {
                plan: 'enterprise',
                referenceId: organizationId,
                seats: '5',
                invoiceAmountCents: '100000',
              },
            }
          : {}),
      })
      return { ownerId, organizationId }
    }
    const enterprise = await organizationOn('enterprise')
    const team = await organizationOn('team_6000')
    expect(await midRunCapEnforcement(enterprise.ownerId, enterprise.organizationId)).toEqual([
      'none',
      'none',
    ])
    expect(await midRunCapEnforcement(team.ownerId, team.organizationId)).toEqual(['none', 'none'])
  })

  it("records an admin's pilot seat change on the sponsorship, which a later webhook cannot revert", async () => {
    const ownerId = await createUser()
    const organizationId = await createOrganizationWith(ownerId)
    const pilotSubscriptionId = generateId()
    await db.insert(subscription).values({
      id: pilotSubscriptionId,
      plan: 'enterprise',
      referenceId: organizationId,
      status: 'active',
      seats: 1,
      stripeCustomerId: `cus_${generateId()}`,
      stripeSubscriptionId: `sub_pilot_${generateId()}`,
      periodStart: new Date(Date.now() - DAY_MS),
      periodEnd: new Date(Date.now() + 29 * DAY_MS),
      metadata: {
        plan: 'enterprise',
        referenceId: organizationId,
        seats: '5',
        invoiceAmountCents: '100000',
        sponsored: 'true',
      },
    })
    await insertPilotSponsorship(pilotSubscriptionId, organizationId, 5)

    await updateDashboardEnterpriseSeats(organizationId, 8, {
      id: null,
      name: 'admin-api',
      email: null,
    })

    const [sponsorship] = await db
      .select()
      .from(subscriptionSponsorship)
      .where(eq(subscriptionSponsorship.subscriptionId, pilotSubscriptionId))
    // Stripe bills a pilot one unit whatever its seats, so the change needs no sponsorship sync.
    expect(sponsorship).toMatchObject({ seats: 8, revision: 0 })
  })

  it('refuses to turn on self-serve for a sponsored pilot', async () => {
    const ownerId = await createUser()
    const organizationId = await createOrganizationWith(ownerId)
    const pilotSubscriptionId = generateId()
    await db.insert(subscription).values({
      id: pilotSubscriptionId,
      plan: 'enterprise',
      referenceId: organizationId,
      status: 'active',
      seats: 5,
      stripeCustomerId: `cus_${generateId()}`,
      stripeSubscriptionId: `sub_pilot_${generateId()}`,
      periodStart: new Date(Date.now() - DAY_MS),
      periodEnd: new Date(Date.now() + 29 * DAY_MS),
      metadata: {
        plan: 'enterprise',
        referenceId: organizationId,
        seats: '5',
        invoiceAmountCents: '100000',
        sponsored: 'true',
      },
    })
    await insertPilotSponsorship(pilotSubscriptionId, organizationId, 5)
    await expect(
      updateDashboardEnterpriseSelfServe(
        organizationId,
        { enabled: true, seatPriceUsd: 25 },
        { id: null, name: 'admin-api', email: null }
      )
    ).rejects.toThrow('Sponsored pilots cannot use self-serve')
  })

  it("records a pilot's sponsorship from its issue when Stripe first reports it", async () => {
    const ownerId = await createUser()
    const organizationId = await createOrganizationWith(ownerId)
    const endsAt = inDays(90)
    const view = await issueEnterpriseProvisioning({
      ownerUserId: ownerId,
      invoiceAmountUsd: 1000,
      billingInterval: 'month',
      seats: 5,
      usageLimitCredits: 1000,
      sponsorshipEndsAt: endsAt,
      requestedByEmail: 'admin-api',
      requestedByUserId: null,
    })
    await runEnterpriseProvision(view.id)
    const [created] = stripeFake.state.subscriptions
    const [item] = created?.items.data ?? []
    if (!created || !item) throw new Error('no Stripe subscription')
    // The fake keeps only the price id on an item; Stripe returns the price the issue created.
    Object.assign(item.price, { currency: 'usd', unit_amount: 100_000 })
    Object.assign(item.price.recurring, { interval_count: 1 })

    await handleManualEnterpriseSubscription(
      createMockStripeEvent('customer.subscription.created', created, { id: `evt_${generateId()}` })
    )

    const [row] = await db
      .select({ sponsorship: subscriptionSponsorship })
      .from(subscription)
      .innerJoin(
        subscriptionSponsorship,
        eq(subscriptionSponsorship.subscriptionId, subscription.id)
      )
      .where(eq(subscription.referenceId, organizationId))
    expect(row?.sponsorship).toMatchObject({
      kind: 'enterprise',
      seats: 5,
      endsAt: new Date(endsAt),
      continuedAt: null,
    })
  })

  it('refuses to pause payment collection on a sponsorship', async () => {
    const ownerId = await createUser()
    await expect(
      issueEnterpriseProvisioning({
        ownerUserId: ownerId,
        invoiceAmountUsd: 1000,
        seats: 5,
        pausePaymentCollection: true,
        sponsorshipEndsAt: inDays(90),
        requestedByEmail: 'admin-api',
        requestedByUserId: null,
      })
    ).rejects.toThrow('A sponsorship has no payment collection to pause')
  })
})

describe("closing a sponsored Team's billing period", () => {
  const actor = { id: null, name: 'admin-api', email: null }

  /**
   * A sponsored Team holding `credit` in grants, its last period's usage `overAllowance` past what
   * the plan covers: the allowance and one week's refresh for every seat.
   */
  async function sponsoredTeamWithClosedUsage(credit: number, overAllowance: number) {
    const ownerId = await createUser()
    const result = await issue(ownerId, 2)
    await runIssueOperation(result.operationId)
    await grantDashboardOrganizationBalance(
      result.organizationId,
      credit,
      'hackathon',
      generateId(),
      actor
    )
    const active = await readSubscription(result.subscriptionId)
    if (!active.periodStart) throw new Error('period missing')
    const periodStart = active.periodStart
    const closedStart = new Date(periodStart.getTime() - 30 * DAY_MS)
    await db
      .update(subscription)
      .set({ lastClosedPeriodStart: closedStart })
      .where(eq(subscription.id, result.subscriptionId))
    const allowance = getOrgIncludedUsageDollars(active)
    const weekOfRefresh = getPlanWeeklyRefreshDollars(active.plan) * (active.seats ?? 1)
    await db.insert(usageLog).values({
      id: generateId(),
      userId: ownerId,
      category: 'model',
      source: 'workflow',
      description: 'sponsored usage past the allowance',
      cost: String(allowance + weekOfRefresh + overAllowance),
      billingEntityType: 'organization',
      billingEntityId: result.organizationId,
      billingPeriodStart: closedStart,
      billingPeriodEnd: periodStart,
      createdAt: new Date(closedStart.getTime() + DAY_MS),
    })
    const row = await readSubscription(result.subscriptionId)
    return { ...result, ownerId, row, allowance }
  }

  async function readCreditBalance(organizationId: string): Promise<number> {
    const [row] = await db
      .select({ creditBalance: organization.creditBalance })
      .from(organization)
      .where(eq(organization.id, organizationId))
    return Number(row?.creditBalance)
  }

  async function readOverageInvoices(stripeSubscriptionId: string | null) {
    return db
      .select({ id: outboxEvent.id })
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.eventType, 'stripe.threshold-overage-invoice'),
          sql`${outboxEvent.payload} ->> 'stripeSubscriptionId' = ${stripeSubscriptionId}`
        )
      )
  }

  it('spends credit on usage past the allowance and carries only the rest into the next limit', async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 30)

    const closed = await closeElapsedBillingPeriod(team.row, { bypassSettlementGrace: true })

    expect(closed.status).toBe('closed')
    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(70, 6)
    expect(await readOrganizationUsageLimit(team.organizationId)).toBeCloseTo(
      team.allowance + 70,
      6
    )
    expect(await readOverageInvoices(team.row.stripeSubscriptionId)).toHaveLength(0)
  })

  async function lockOrganizationRow(tx: DbTransaction, organizationId: string) {
    await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for('update')
  }

  async function recordLateUsage(
    team: Awaited<ReturnType<typeof sponsoredTeamWithClosedUsage>>,
    cost: number
  ) {
    const closedStart = team.row.lastClosedPeriodStart
    if (!closedStart || !team.row.periodStart) throw new Error('period missing')
    await db.insert(usageLog).values({
      id: generateId(),
      userId: team.ownerId,
      category: 'model',
      source: 'workflow',
      description: 'a run that started before the rollover and finished after it',
      cost: String(cost),
      billingEntityType: 'organization',
      billingEntityId: team.organizationId,
      billingPeriodStart: closedStart,
      billingPeriodEnd: team.row.periodStart,
      createdAt: new Date(closedStart.getTime() + DAY_MS),
    })
  }

  it('takes what the elapsed period owes from credit at the rollover', async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 30)

    await syncSubscriptionUsageLimits(team.row)

    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(70, 6)
    expect(await readOrganizationUsageLimit(team.organizationId)).toBeCloseTo(
      team.allowance + 70,
      6
    )
  })

  it('takes nothing more at the close for what the rollover already settled', async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 30)
    await syncSubscriptionUsageLimits(team.row)

    await closeElapsedBillingPeriod(team.row, { bypassSettlementGrace: true })

    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(70, 6)
    expect(await readOrganizationUsageLimit(team.organizationId)).toBeCloseTo(
      team.allowance + 70,
      6
    )
  })

  it('settles the rollover once when the sync runs again', async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 30)

    await syncSubscriptionUsageLimits(team.row)
    await syncSubscriptionUsageLimits(team.row)

    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(70, 6)
  })

  it('makes purchased credit fully usable while the elapsed period is unclosed', async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 30)
    await syncSubscriptionUsageLimits(team.row)

    await purchaseCredit(team.organizationId, 50)
    const beforeClose = await readOrganizationUsageLimit(team.organizationId)
    await syncSubscriptionUsageLimits(team.row)
    await closeElapsedBillingPeriod(team.row, { bypassSettlementGrace: true })

    expect(beforeClose).toBeCloseTo(team.allowance + 120, 6)
    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(120, 6)
    expect(await readOrganizationUsageLimit(team.organizationId)).toBeCloseTo(
      team.allowance + 120,
      6
    )
  })

  it('settles the elapsed period once when a purchase and a grant race, and keeps both', async () => {
    // $0 of credit and $30 owed when the period rolled; a $10 purchase and a $10 grant land at once.
    const team = await sponsoredTeamWithClosedUsage(0, 30)
    const limitBefore = await readOrganizationUsageLimit(team.organizationId)

    await Promise.all([
      purchaseCredit(team.organizationId, 10),
      grantDashboardOrganizationBalance(team.organizationId, 10, 'race', generateId(), actor),
    ])

    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(20, 6)
    expect(await readOrganizationUsageLimit(team.organizationId)).toBeCloseTo(
      team.allowance + 20,
      6
    )
    expect(limitBefore).toBeLessThanOrEqual(team.allowance)
  })

  it.each([
    [
      'a purchase',
      async (team: { organizationId: string }) => {
        await purchaseCredit(team.organizationId, 10)
      },
    ],
    [
      'an admin credit issue',
      async (team: { ownerId: string }) => {
        const response = await ISSUE_CREDITS(
          new NextRequest('http://localhost/api/v1/admin/credits', {
            method: 'POST',
            headers: {
              'x-admin-key': 'sponsored-integration-admin-key',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ userId: team.ownerId, amount: 10 }),
          }),
          createRouteContext({})
        )
        expect(response.status).toBe(200)
      },
    ],
    [
      'a dashboard grant',
      async (team: { organizationId: string }) => {
        await grantDashboardOrganizationBalance(
          team.organizationId,
          10,
          'top-up',
          generateId(),
          actor
        )
      },
    ],
  ])(
    'raises the limit by all of %s made while the elapsed period is unclosed',
    async (_path, add) => {
      // $0 of credit and $30 owed when the period rolled; the credit lands before any settlement.
      const team = await sponsoredTeamWithClosedUsage(0, 30)

      await add(team)

      // The sponsorship absorbs what the elapsed period owed; the new credit is not spent on it.
      expect(await readCreditBalance(team.organizationId)).toBeCloseTo(10, 6)
      expect(await readOrganizationUsageLimit(team.organizationId)).toBeCloseTo(
        team.allowance + 10,
        6
      )
    }
  )

  it('settles only what usage recorded after the rollover adds', async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 30)
    await syncSubscriptionUsageLimits(team.row)
    await recordLateUsage(team, 20)

    await syncSubscriptionUsageLimits(team.row)

    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(50, 6)
    expect(await readOrganizationUsageLimit(team.organizationId)).toBeCloseTo(
      team.allowance + 50,
      6
    )
  })

  it('releases nothing when an older measurement is applied after a newer one settled', async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 30)
    const stale = await measureSponsoredTeamOwed(team.organizationId)
    await recordLateUsage(team, 20)
    await syncSubscriptionUsageLimits(team.row)

    await db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, team.organizationId)
      await lockOrganizationRow(tx, team.organizationId)
      await applySponsoredTeamLimitTx(tx, team.organizationId, stale)
    })

    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(50, 6)
    expect(await readOrganizationUsageLimit(team.organizationId)).toBeCloseTo(
      team.allowance + 50,
      6
    )
  })

  it('settles nothing from a measurement of a period that has since closed', async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 30)
    const earlier = await measureSponsoredTeamOwed(team.organizationId)
    await closeElapsedBillingPeriod(team.row, { bypassSettlementGrace: true })
    if (!team.row.periodStart) throw new Error('period missing')
    await db
      .update(subscription)
      .set({ periodStart: new Date(team.row.periodStart.getTime() + 30 * DAY_MS) })
      .where(eq(subscription.id, team.subscriptionId))

    await db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, team.organizationId)
      await lockOrganizationRow(tx, team.organizationId)
      await applySponsoredTeamLimitTx(tx, team.organizationId, earlier)
    })

    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(70, 6)
  })

  it('counts the rollover settlement when the close catches up after missed sweeps', async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 30)
    const closedStart = team.row.lastClosedPeriodStart
    if (!closedStart) throw new Error('period missing')
    await db
      .update(subscription)
      .set({ lastClosedPeriodStart: new Date(closedStart.getTime() - 30 * DAY_MS) })
      .where(eq(subscription.id, team.subscriptionId))
    const lagging = await readSubscription(team.subscriptionId)
    await syncSubscriptionUsageLimits(lagging)

    await closeElapsedBillingPeriod(lagging, { bypassSettlementGrace: true })

    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(70, 6)
  })

  it("settles a later period's overage in full when an earlier period's settlement was never closed", async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 30)
    await syncSubscriptionUsageLimits(team.row)
    if (!team.row.periodStart) throw new Error('period missing')
    const nextPeriodStart = new Date(team.row.periodStart.getTime() + 30 * DAY_MS)
    await db
      .update(subscription)
      .set({ periodStart: nextPeriodStart })
      .where(eq(subscription.id, team.subscriptionId))
    const weekOfRefresh = getPlanWeeklyRefreshDollars(team.row.plan) * (team.row.seats ?? 1)
    await db.insert(usageLog).values({
      id: generateId(),
      userId: team.ownerId,
      category: 'model',
      source: 'workflow',
      description: 'the next period, also past its allowance',
      cost: String(team.allowance + weekOfRefresh + 40),
      billingEntityType: 'organization',
      billingEntityId: team.organizationId,
      billingPeriodStart: team.row.periodStart,
      billingPeriodEnd: nextPeriodStart,
      createdAt: new Date(team.row.periodStart.getTime() + DAY_MS),
    })

    await syncSubscriptionUsageLimits(await readSubscription(team.subscriptionId))

    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(30, 6)
  })

  it("does not count an earlier period's settlement when closing a later period", async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 30)
    await syncSubscriptionUsageLimits(team.row)
    if (!team.row.periodStart) throw new Error('period missing')
    const nextPeriodStart = new Date(team.row.periodStart.getTime() + 30 * DAY_MS)
    await db
      .update(subscription)
      .set({ periodStart: nextPeriodStart })
      .where(eq(subscription.id, team.subscriptionId))
    const weekOfRefresh = getPlanWeeklyRefreshDollars(team.row.plan) * (team.row.seats ?? 1)
    await db.insert(usageLog).values({
      id: generateId(),
      userId: team.ownerId,
      category: 'model',
      source: 'workflow',
      description: 'the next period, also past its allowance',
      cost: String(team.allowance + weekOfRefresh + 40),
      billingEntityType: 'organization',
      billingEntityId: team.organizationId,
      billingPeriodStart: team.row.periodStart,
      billingPeriodEnd: nextPeriodStart,
      createdAt: new Date(team.row.periodStart.getTime() + DAY_MS),
    })

    await closeElapsedBillingPeriod(await readSubscription(team.subscriptionId), {
      bypassSettlementGrace: true,
    })

    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(30, 6)
  })

  it('releases no credit while a close is pending and no measurement of it is at hand', async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 30)
    const before = await readOrganizationUsageLimit(team.organizationId)

    const outcome = await db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, team.organizationId)
      await lockOrganizationRow(tx, team.organizationId)
      return applySponsoredTeamLimitTx(tx, team.organizationId, null)
    })

    expect(outcome).toBe('unmeasured')
    expect(await readOrganizationUsageLimit(team.organizationId)).toBeCloseTo(before, 6)
    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(100, 6)
  })

  it('takes usage recorded after the last settle at the close', async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 30)
    await syncSubscriptionUsageLimits(team.row)
    await recordLateUsage(team, 20)

    await closeElapsedBillingPeriod(team.row, { bypassSettlementGrace: true })

    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(50, 6)
    expect(await readOrganizationUsageLimit(team.organizationId)).toBeCloseTo(
      team.allowance + 50,
      6
    )
  })

  it('absorbs what the credit cannot cover, so credit bought later funds only new usage', async () => {
    const team = await sponsoredTeamWithClosedUsage(10, 30)
    await syncSubscriptionUsageLimits(team.row)
    const afterRollover = await readCreditBalance(team.organizationId)

    await purchaseCredit(team.organizationId, 50)
    await closeElapsedBillingPeriod(team.row, { bypassSettlementGrace: true })

    expect(afterRollover).toBe(0)
    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(50, 6)
    expect(await readOrganizationUsageLimit(team.organizationId)).toBeCloseTo(
      team.allowance + 50,
      6
    )
  })

  it('makes a dashboard grant fully usable while the elapsed period is unclosed', async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 30)
    await syncSubscriptionUsageLimits(team.row)

    const granted = await grantDashboardOrganizationBalance(
      team.organizationId,
      10,
      'hackathon',
      generateId(),
      actor
    )
    await closeElapsedBillingPeriod(team.row, { bypassSettlementGrace: true })

    expect(granted.usageLimitDollars).toBeCloseTo(team.allowance + 80, 6)
    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(80, 6)
    expect(await readOrganizationUsageLimit(team.organizationId)).toBeCloseTo(
      team.allowance + 80,
      6
    )
  })

  it('settles the rollover when a dashboard grant arrives before the rollover sync', async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 30)

    const granted = await grantDashboardOrganizationBalance(
      team.organizationId,
      10,
      'hackathon',
      generateId(),
      actor
    )

    expect(granted.usageLimitDollars).toBeCloseTo(team.allowance + 80, 6)
    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(80, 6)
  })

  it('raises a replacement plan for purchased credit even when the purchase read the ended sponsorship', async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 0)
    await db
      .update(subscription)
      .set({ status: 'canceled' })
      .where(eq(subscription.id, team.subscriptionId))
    const replacementId = generateId()
    await db.insert(subscription).values({
      id: replacementId,
      plan: 'team_6000',
      referenceId: team.organizationId,
      status: 'active',
      seats: 1,
      stripeCustomerId: `cus_${generateId()}`,
      stripeSubscriptionId: `sub_replacement_${generateId()}`,
      periodStart: new Date(Date.now() - DAY_MS),
      periodEnd: new Date(Date.now() + 29 * DAY_MS),
    })
    const replacementAllowance = getOrgIncludedUsageDollars(await readSubscription(replacementId))
    await db
      .update(organization)
      .set({ orgUsageLimit: String(replacementAllowance + 100) })
      .where(eq(organization.id, team.organizationId))

    await addCredits('organization', team.organizationId, 50)
    await setUsageLimitForCredits(
      'organization',
      team.organizationId,
      team.row,
      team.row.seats,
      150
    )

    expect(team.allowance).toBeGreaterThan(replacementAllowance)
    expect(await readOrganizationUsageLimit(team.organizationId)).toBeCloseTo(
      replacementAllowance + 150,
      6
    )
  })

  it("settles a replaced sponsorship's closed period without overwriting its replacement's limit", async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 30)
    await db
      .update(subscription)
      .set({ status: 'canceled' })
      .where(eq(subscription.id, team.subscriptionId))
    await db.insert(subscription).values({
      id: generateId(),
      plan: 'team_25000',
      referenceId: team.organizationId,
      status: 'active',
      seats: 2,
      stripeCustomerId: `cus_${generateId()}`,
      stripeSubscriptionId: `sub_replacement_${generateId()}`,
      periodStart: new Date(Date.now() - DAY_MS),
      periodEnd: new Date(Date.now() + 29 * DAY_MS),
    })
    await db
      .update(organization)
      .set({ orgUsageLimit: '99999' })
      .where(eq(organization.id, team.organizationId))

    await closeElapsedBillingPeriod(team.row, { bypassSettlementGrace: true })

    expect(await readCreditBalance(team.organizationId)).toBeCloseTo(70, 6)
    expect(await readOrganizationUsageLimit(team.organizationId)).toBe(99999)
  })

  /** A sponsored Team in its final period holding 100 in credit, its usage 30 past the plan. */
  async function sponsoredTeamEndingWithUsage() {
    const ownerId = await createUser()
    const result = await issue(ownerId, 2)
    await runIssueOperation(result.operationId)
    await grantDashboardOrganizationBalance(
      result.organizationId,
      100,
      'hackathon',
      generateId(),
      actor
    )
    const active = await readSubscription(result.subscriptionId)
    if (!active.periodStart || !active.periodEnd) throw new Error('period missing')
    await db
      .update(subscription)
      .set({ lastClosedPeriodStart: active.periodStart })
      .where(eq(subscription.id, result.subscriptionId))
    const allowance = getOrgIncludedUsageDollars(active)
    const weekOfRefresh = getPlanWeeklyRefreshDollars(active.plan) * (active.seats ?? 1)
    await db.insert(usageLog).values({
      id: generateId(),
      userId: ownerId,
      category: 'model',
      source: 'workflow',
      description: 'final sponsored period past the allowance',
      cost: String(allowance + weekOfRefresh + 30),
      billingEntityType: 'organization',
      billingEntityId: result.organizationId,
      billingPeriodStart: active.periodStart,
      billingPeriodEnd: active.periodEnd,
      createdAt: new Date(active.periodStart.getTime() + 1000),
    })
    await ensureUserStatsExists(ownerId)
    return {
      organizationId: result.organizationId,
      ending: await readSubscription(result.subscriptionId),
    }
  }

  it('spends credit on the final period when the sponsorship is deleted, without invoicing', async () => {
    const { organizationId, ending } = await sponsoredTeamEndingWithUsage()

    await handleSubscriptionDeleted(ending, `evt_${generateId()}`)

    expect(await readCreditBalance(organizationId)).toBeCloseTo(70, 6)
    expect(await readOverageInvoices(ending.stripeSubscriptionId)).toHaveLength(0)
  })

  it('spends the final period credit once when the deletion is processed again', async () => {
    const { organizationId, ending } = await sponsoredTeamEndingWithUsage()

    await handleSubscriptionDeleted(ending, `evt_${generateId()}`)
    await handleSubscriptionDeleted(ending, `evt_${generateId()}`)

    expect(await readCreditBalance(organizationId)).toBeCloseTo(70, 6)
  })

  it('never invoices usage past the credit, and leaves the next limit at the allowance', async () => {
    const team = await sponsoredTeamWithClosedUsage(100, 150)

    await closeElapsedBillingPeriod(team.row, { bypassSettlementGrace: true })

    expect(await readCreditBalance(team.organizationId)).toBe(0)
    expect(await readOrganizationUsageLimit(team.organizationId)).toBeCloseTo(team.allowance, 6)
    expect(await readOverageInvoices(team.row.stripeSubscriptionId)).toHaveLength(0)
  })
})

describe('issuing against state that changed underneath it', () => {
  it('refuses to create the Stripe subscription once the selected owner no longer owns the organization', async () => {
    const ownerId = await createUser()
    const newOwnerId = await createUser()
    const result = await issue(ownerId)
    await db
      .update(member)
      .set({ role: 'admin' })
      .where(and(eq(member.organizationId, result.organizationId), eq(member.userId, ownerId)))
    await db.insert(member).values({
      id: generateId(),
      userId: newOwnerId,
      organizationId: result.organizationId,
      role: 'owner',
      createdAt: new Date(),
    })

    await expect(runIssueOperation(result.operationId)).rejects.toThrow(
      'organization owner changed'
    )
    expect(stripeFake.state.subscriptions).toHaveLength(0)
  })

  it('refuses to create the Stripe subscription once members joined past the issued seats', async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId, 1)
    await db.insert(member).values({
      id: generateId(),
      userId: await createUser(),
      organizationId: result.organizationId,
      role: 'member',
      createdAt: new Date(),
    })

    await expect(runIssueOperation(result.operationId)).rejects.toThrow(
      'Issued seats are below the occupied or reserved seats'
    )
    expect(stripeFake.state.subscriptions).toHaveLength(0)
  })

  it('retries instead of overwriting a status a webhook recorded while the issue read Stripe', async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    stripeFake.subscriptions.retrieve.mockImplementationOnce(async (id: string) => {
      await db
        .update(subscription)
        .set({ status: 'past_due' })
        .where(eq(subscription.id, result.subscriptionId))
      const found = stripeFake.state.subscriptions.find((sub) => sub.id === id)
      if (!found) throw new Error(`No such subscription: ${id}`)
      return found
    })

    await expect(runIssueOperation(result.operationId)).rejects.toThrow('changed while its issue')

    expect((await readSubscription(result.subscriptionId)).status).toBe('past_due')
  })

  it('retries instead of restoring the period a renewal recorded while the issue read Stripe', async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    const renewedStart = new Date('2031-01-01T00:00:00.000Z')
    const renewedEnd = new Date('2031-02-01T00:00:00.000Z')
    stripeFake.subscriptions.retrieve.mockImplementationOnce(async (id: string) => {
      await db
        .update(subscription)
        .set({ periodStart: renewedStart, periodEnd: renewedEnd })
        .where(eq(subscription.id, result.subscriptionId))
      const found = stripeFake.state.subscriptions.find((sub) => sub.id === id)
      if (!found) throw new Error(`No such subscription: ${id}`)
      return found
    })

    await expect(runIssueOperation(result.operationId)).rejects.toThrow('changed while its issue')

    const row = await readSubscription(result.subscriptionId)
    expect(row.periodStart?.toISOString()).toBe(renewedStart.toISOString())
    expect(row.periodEnd?.toISOString()).toBe(renewedEnd.toISOString())
  })

  it('issues over HTTP as the dashboard admin, who is recorded as the requester', async () => {
    const adminId = await createUser()
    const ownerId = await createUser()

    const response = await issueOverHttp({
      email: `${adminId}@sponsored.test`,
      body: {
        plan: 'pro_for_teams',
        ownerUserId: ownerId,
        organizationName: 'HTTP Team',
        seats: 3,
        endsAt: inDays(60),
      },
    })

    expect(response.status).toBe(200)
    const { data } = await response.json()
    organizationIds.push(data.organizationId)
    expect(data).toMatchObject({ plan: 'pro_for_teams', seats: 3 })
    const [event] = await db.select().from(outboxEvent).where(eq(outboxEvent.id, data.operationId))
    expect((event?.payload as Record<string, unknown>).requestedBy).toEqual({
      userId: adminId,
      name: 'Sponsored Test',
      email: `${adminId}@sponsored.test`,
    })
  })

  it('refuses an admin past the Admin request budget before reading the request', async () => {
    // Every deployment-key request shares one Admin budget, so start this test from a full one.
    await getRedisClient().flushdb()
    try {
      const send = () => issueOverHttp({ email: 'busy-admin@sim.test', body: {} })
      for (let sent = 0; sent < 120; sent++) {
        expect((await send()).status).toBe(400)
      }

      const refused = await send()

      expect(refused.status).toBe(429)
      expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0)
    } finally {
      await getRedisClient().flushdb()
    }
  })

  it('refuses a read-only Admin credential over HTTP and issues nothing', async () => {
    const ownerId = await createUser()
    const { secret, credential } = await issueAdminCredential.execute({
      principal: {
        kind: 'admin',
        credential: { kind: 'environment', humanEmail: 'operator@sim.test' },
        access: 'write',
      },
      input: { name: 'Read-only sponsorship test', access: 'read', expiresInDays: 1 },
    })
    adminCredentialIds.push(credential.id)

    const response = await ISSUE_SPONSORSHIP(
      new NextRequest('http://localhost/api/v1/admin/dashboard/sponsored-organizations', {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          plan: 'pro_for_teams',
          ownerUserId: ownerId,
          organizationName: 'Read-only Team',
          seats: 3,
          endsAt: inDays(60),
        }),
      })
    )

    expect(response.status).toBe(403)
    expect(await sponsorshipIssuesFor(ownerId)).toBe(0)
  })

  it('refuses a caller who is not a platform administrator and issues nothing', async () => {
    const ownerId = await createUser()

    const issuing = issueSponsorship.execute({
      principal: createSessionPrincipal({ userId: ownerId }),
      input: {
        plan: 'pro_for_teams',
        ownerUserId: ownerId,
        organizationName: 'Self-issued Team',
        seats: 3,
        endsAt: inDays(60),
        workspaceIds: [],
        invitations: [],
      },
    })

    await expect(issuing).rejects.toMatchObject({ code: 'forbidden' })
    expect(await sponsorshipIssuesFor(ownerId)).toBe(0)
  })

  it('answers an issue the terms cannot satisfy with 400 and its reason over HTTP', async () => {
    const ownerId = await createUser()
    await issue(ownerId)

    const response = await issueOverHttp({
      email: 'ops@sim.test',
      body: { plan: 'pro_for_teams', ownerUserId: ownerId, seats: 3, endsAt: inDays(60) },
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      error: {
        code: 'BAD_REQUEST',
        message: expect.stringContaining('Organization already has a subscription'),
      },
    })
  })
})

describe('changing a sponsored plan', () => {
  afterAll(() => {
    sessionUser.id = null
  })

  it("refuses the owner's own plan switch and leaves the sponsorship as issued", async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    await runIssueOperation(result.operationId)
    const before = await readSubscription(result.subscriptionId)
    sessionUser.id = ownerId

    const response = await switchPlanRoute(
      new NextRequest('http://localhost/api/billing/switch-plan', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ targetPlanName: 'team_25000', interval: 'year' }),
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      error: 'Sponsored plan changes must be handled via support',
    })
    expect(await readSubscription(result.subscriptionId)).toMatchObject({
      plan: before.plan,
      billingInterval: before.billingInterval,
    })
  })
})

describe('personal plan conversion during a sponsorship', () => {
  it("refuses to move the owner's personal Team plan into an organization whose sponsorship is still being issued", async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    expect((await readSubscription(result.subscriptionId)).status).toBe('issuing')
    const personalId = generateId()
    await db.insert(subscription).values({
      id: personalId,
      plan: 'team_25000',
      referenceId: ownerId,
      status: 'active',
      seats: 1,
      stripeCustomerId: `cus_${generateId()}`,
      stripeSubscriptionId: `sub_personal_${generateId()}`,
    })

    await expect(
      db.transaction((tx) =>
        ensureOrganizationForTeamSubscriptionTx(
          tx,
          {
            id: personalId,
            plan: 'team_25000',
            referenceId: ownerId,
            status: 'active',
            seats: 1,
            workspaceIdsToAttach: [],
          },
          { type: 'system', name: 'Test' }
        )
      )
    ).rejects.toThrow('sponsorship')
    const personal = await readSubscription(personalId)
    expect(personal.referenceId).toBe(ownerId)
  })
})

describe('admin billing edits on a sponsorship', () => {
  const actor = { id: null, name: 'admin-api', email: null }

  it("raises a sponsored Team's usage limit by a credit grant", async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    await runIssueOperation(result.operationId)
    const limitBefore = await readOrganizationUsageLimit(result.organizationId)

    const granted = await grantDashboardOrganizationBalance(
      result.organizationId,
      50,
      'hackathon prize',
      generateId(),
      actor
    )

    expect(granted.prepaidBalanceDollars).toBe(50)
    expect(await readOrganizationUsageLimit(result.organizationId)).toBe(limitBefore + 50)
  })

  it('reports a sponsorship that ended without continuing as not sponsored, so plans can be chosen', async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    await runIssueOperation(result.operationId)
    const read = () =>
      getOrganizationBillingSummary.execute({
        principal: createSessionPrincipal({ userId: ownerId }),
        input: { organizationId: result.organizationId },
      })
    expect((await read()).sponsored).toBe(true)

    // Stripe ended the sponsored subscription; nothing replaced it.
    await db
      .update(subscription)
      .set({ status: 'canceled', endedAt: new Date() })
      .where(eq(subscription.id, result.subscriptionId))

    // The billing page enables Explore plans and the plan controls from this flag.
    expect((await read()).sponsored).toBe(false)
  })

  it('shows the allowance as included usage and the credit on top of it in the billing summary', async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    await runIssueOperation(result.operationId)
    await grantDashboardOrganizationBalance(
      result.organizationId,
      50,
      'hackathon prize',
      generateId(),
      actor
    )
    const allowance = getOrgIncludedUsageDollars(await readSubscription(result.subscriptionId))

    const summary = await getOrganizationBillingSummary.execute({
      principal: createSessionPrincipal({ userId: ownerId }),
      input: { organizationId: result.organizationId },
    })

    expect(summary.minimumBillingAmount).toBeCloseTo(allowance, 6)
    expect(summary.totalUsageLimit).toBeCloseTo(allowance + 50, 6)
  })

  it("refuses an admin edit of a sponsored Team's usage limit", async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    await runIssueOperation(result.operationId)
    const limitBefore = await readOrganizationUsageLimit(result.organizationId)

    await expect(
      updateDashboardOrganizationLimits(result.organizationId, { usageLimitDollars: 99_999 }, actor)
    ).rejects.toThrow('grant credit')
    expect(await readOrganizationUsageLimit(result.organizationId)).toBe(limitBefore)
  })

  it('raises the usage limit for a credit grant once the sponsorship has ended', async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    await runIssueOperation(result.operationId)
    const limitBefore = await readOrganizationUsageLimit(result.organizationId)
    await db
      .update(subscription)
      .set({ status: 'canceled', endedAt: new Date() })
      .where(eq(subscription.id, result.subscriptionId))

    await grantDashboardOrganizationBalance(
      result.organizationId,
      50,
      'after the hackathon',
      generateId(),
      actor
    )

    expect(await readOrganizationUsageLimit(result.organizationId)).toBeGreaterThanOrEqual(
      limitBefore + 50
    )
  })

  it('counts prepaid credit in a limit edit once the sponsorship has ended', async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    await runIssueOperation(result.operationId)
    await db
      .update(subscription)
      .set({ status: 'canceled', endedAt: new Date() })
      .where(eq(subscription.id, result.subscriptionId))
    await updateDashboardOrganizationLimits(result.organizationId, { usageLimitDollars: 0 }, actor)
    const limitWithoutPrepaid = await readOrganizationUsageLimit(result.organizationId)
    await db
      .update(organization)
      .set({ creditBalance: '50' })
      .where(eq(organization.id, result.organizationId))

    await updateDashboardOrganizationLimits(result.organizationId, { usageLimitDollars: 0 }, actor)

    expect(await readOrganizationUsageLimit(result.organizationId)).toBe(limitWithoutPrepaid + 50)
  })

  it("sets a sponsored pilot's limit to what the admin asked, whatever prepaid it holds", async () => {
    const ownerId = await createUser()
    const organizationId = await createOrganizationWith(ownerId)
    await db
      .update(organization)
      .set({ creditBalance: '25' })
      .where(eq(organization.id, organizationId))
    const subscriptionId = generateId()
    await db.insert(subscription).values({
      id: subscriptionId,
      plan: 'enterprise',
      referenceId: organizationId,
      status: 'active',
      seats: 5,
      stripeCustomerId: `cus_${generateId()}`,
      stripeSubscriptionId: `sub_pilot_${generateId()}`,
      periodStart: new Date(Date.now() - DAY_MS),
      periodEnd: new Date(Date.now() + 29 * DAY_MS),
      metadata: {
        plan: 'enterprise',
        referenceId: organizationId,
        seats: '5',
        invoiceAmountCents: '100000',
        sponsored: 'true',
      },
    })
    await insertPilotSponsorship(subscriptionId, organizationId, 5)

    // Below the frozen balance, which must not floor the limit.
    await updateDashboardOrganizationLimits(organizationId, { usageLimitDollars: 20 }, actor)
    const [intent] = await db
      .select({ payload: outboxEvent.payload })
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.eventType, ENTERPRISE_METADATA_SYNC_EVENT_TYPE),
          sql`${outboxEvent.payload}->>'subscriptionId' = ${subscriptionId}`
        )
      )
    const metadata = (intent?.payload as { metadata?: Record<string, unknown> }).metadata
    expect(Number(metadata?.usageLimitCredits)).toBe(dollarsToCredits(20))
  })

  it('records a sponsorship that ended before a retried issue, without activating it', async () => {
    const ownerId = await createUser()
    const result = await issue(ownerId)
    await runIssueOperation(result.operationId)
    // The first attempt lost its checkpoints after creating the Stripe subscription, which an
    // admin then canceled before the retry ran.
    const [created] = stripeFake.state.subscriptions
    if (!created) throw new Error('no Stripe subscription')
    created.status = 'canceled'
    await db
      .update(outboxEvent)
      .set({
        payload: {
          ...((await db.select().from(outboxEvent).where(eq(outboxEvent.id, result.operationId)))[0]
            ?.payload as Record<string, unknown>),
          stripeProgress: {},
        },
      })
      .where(eq(outboxEvent.id, result.operationId))
    await db
      .update(subscription)
      .set({ status: 'issuing', stripeSubscriptionId: null })
      .where(eq(subscription.id, result.subscriptionId))

    await runIssueOperation(result.operationId)

    expect((await readSubscription(result.subscriptionId)).status).toBe('canceled')
  })

  it('keeps a cancellation a webhook recorded while the issue was activating', async () => {
    const ownerId = await createUser()
    const workspaceId = await personalWorkspace(ownerId)
    const result = await issue(ownerId, 3, { workspaceIds: [workspaceId] })
    // The deletion webhook commits after the issue read Stripe (still active) and before it writes.
    stripeFake.subscriptions.retrieve.mockImplementationOnce(async (id: string) => {
      const found = stripeFake.state.subscriptions.find((sub) => sub.id === id)
      if (!found) throw new Error(`No such subscription: ${id}`)
      await db
        .update(subscription)
        .set({ status: 'canceled', endedAt: new Date() })
        .where(eq(subscription.id, result.subscriptionId))
      return found
    })

    await runIssueOperation(result.operationId)

    expect((await readSubscription(result.subscriptionId)).status).toBe('canceled')
    expect(await readSetupEvents(result.operationId)).toHaveLength(0)
  })
})

async function personalWorkspace(ownerId: string, collaboratorIds: string[] = []) {
  const projectId = generateId()
  const workspaceId = generateId()
  await db.insert(project).values({ id: projectId, name: 'Personal', ownerId })
  projectIds.push(projectId)
  await db.insert(workspace).values({
    id: workspaceId,
    projectId,
    name: 'Personal workspace',
    ownerId,
    billedAccountUserId: ownerId,
  })
  workspaceIds.push(workspaceId)
  for (const userId of [ownerId, ...collaboratorIds]) {
    await db.insert(permissions).values({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: userId === ownerId ? 'admin' : 'write',
    })
  }
  return workspaceId
}

/** A pending internal invitation to one of the owner's personal workspaces, as a sweep carries. */
async function pendingWorkspaceInvitation(
  ownerId: string,
  workspaceId: string,
  email = `invitee-${generateId()}@sponsored.test`
) {
  const invitationId = generateId()
  await db.insert(invitation).values({
    id: invitationId,
    kind: 'workspace',
    email,
    inviterId: ownerId,
    role: 'member',
    token: generateId(),
    expiresAt: new Date(Date.now() + 7 * DAY_MS),
  })
  await db.insert(invitationWorkspaceGrant).values({
    id: generateId(),
    invitationId,
    workspaceId,
    permission: 'write',
  })
}

describe("the Stripe plugin and a sponsored Team's row", () => {
  /**
   * The Better Auth Stripe plugin as `lib/auth/auth.ts` wires it, over the real database. Checkout
   * admission always passes: the race it models is an issue committing after Sim admitted a
   * checkout and before the plugin reads the organization's rows.
   */
  function createPluginAuth() {
    return betterAuth({
      baseURL: 'http://localhost:3000',
      secret: 'isolated-integration-fixture-secret-not-a-real-credential',
      database: (options: BetterAuthOptions) => createSimAuthAdapter(options, db),
      emailAndPassword: { enabled: true },
      plugins: [
        stripePlugin({
          stripeClient: requireStripeClient(),
          stripeWebhookSecret: 'whsec_fixture',
          subscription: {
            enabled: true,
            plans: getPlans().filter((plan) => !isEnterprise(plan.name)),
            authorizeReference: async () => true,
          },
        }),
      ],
    })
  }

  async function signUpOwner(auth: ReturnType<typeof createPluginAuth>) {
    const response = await auth.api.signUpEmail({
      body: {
        email: `owner-${generateId()}@sponsored.test`,
        password: 'integration-fixture-password',
        name: 'Owner',
      },
      asResponse: true,
    })
    expect(response.status).toBe(200)
    const { user: created } = (await response.json()) as { user: { id: string } }
    userIds.push(created.id)
    const cookie = response.headers
      .getSetCookie()
      .map((header) => header.split(';')[0])
      .join('; ')
    return { ownerId: created.id, cookie }
  }

  function deliverWebhook(auth: ReturnType<typeof createPluginAuth>, event: Stripe.Event) {
    return auth.handler(
      new Request('http://localhost:3000/api/auth/stripe/webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=fixture' },
        body: JSON.stringify(event),
      })
    )
  }

  it('never binds a Checkout to the row of a sponsorship still being issued', async () => {
    const auth = createPluginAuth()
    const { ownerId, cookie } = await signUpOwner(auth)
    await db
      .update(user)
      .set({ stripeCustomerId: `cus_${generateId()}` })
      .where(eq(user.id, ownerId))
    const result = await issue(ownerId)
    const issued = await readSubscription(result.subscriptionId)

    const response = await auth.handler(
      new Request('http://localhost:3000/api/auth/subscription/upgrade', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie, origin: 'http://localhost:3000' },
        body: JSON.stringify({
          plan: 'team_25000',
          referenceId: result.organizationId,
          seats: 9,
          successUrl: '/',
          cancelUrl: '/',
        }),
      })
    )

    expect(response.status).toBe(200)
    const [session] = stripeFake.state.sessions
    expect(session?.metadata.subscriptionId).toBeDefined()
    expect(session?.metadata.subscriptionId).not.toBe(result.subscriptionId)
    expect(await readSubscription(result.subscriptionId)).toMatchObject({
      plan: issued.plan,
      seats: issued.seats,
      status: issued.status,
    })
  })

  it('applies Stripe webhooks that arrive before activation to the issued row alone', async () => {
    const auth = createPluginAuth()
    const ownerId = await createUser()
    const customerId = `cus_${generateId()}`
    await db.update(user).set({ stripeCustomerId: customerId }).where(eq(user.id, ownerId))
    // The owner's own plan on the same customer: the row the plugin falls back to when no row
    // matches the subscription it is told about.
    const personalId = generateId()
    await db.insert(subscription).values({
      id: personalId,
      plan: 'pro_6000',
      referenceId: ownerId,
      status: 'active',
      seats: 1,
      stripeCustomerId: customerId,
      stripeSubscriptionId: `sub_personal_${generateId()}`,
    })
    const personalBefore = await readSubscription(personalId)
    const result = await issue(ownerId)
    // Stripe reports the new subscription while the issue is between its create and activation.
    stripeFake.subscriptions.retrieve.mockImplementationOnce(async (id: string) => {
      const created = stripeFake.state.subscriptions.find((sub) => sub.id === id)
      if (!created) throw new Error(`No such subscription: ${id}`)
      for (const type of ['customer.subscription.created', 'customer.subscription.updated']) {
        const response = await deliverWebhook(
          auth,
          createMockStripeEvent(type, created, { id: `evt_${generateId()}` })
        )
        expect(response.status).toBe(200)
      }
      return created
    })

    await expect(runIssueOperation(result.operationId)).rejects.toThrow('retrying')
    await runIssueOperation(result.operationId)

    const [created] = stripeFake.state.subscriptions
    const bound = await db
      .select({ id: subscription.id })
      .from(subscription)
      .where(eq(subscription.stripeSubscriptionId, created?.id ?? ''))
    expect(bound).toEqual([{ id: result.subscriptionId }])
    expect(await readSubscription(result.subscriptionId)).toMatchObject({
      referenceId: result.organizationId,
      status: 'active',
      sponsorship: { kind: 'team', continuedAt: null },
    })
    expect(await readSubscription(personalId)).toEqual(personalBefore)
    const ownerRows = await db
      .select({ id: subscription.id })
      .from(subscription)
      .where(eq(subscription.referenceId, ownerId))
    expect(ownerRows).toEqual([{ id: personalId }])
  })
})

describe('counting the seats an issue needs', () => {
  it('does not count a swept invitee who already belongs to another organization when the owner has no organization yet', async () => {
    const ownerId = await createUser()
    const workspaceId = await personalWorkspace(ownerId)
    const elsewhereId = await createUser()
    await createOrganizationWith(await createUser(), [elsewhereId])
    await pendingWorkspaceInvitation(ownerId, workspaceId, `${elsewhereId}@sponsored.test`)

    const requirement = await getIssuanceSeatRequirement({
      executor: db,
      organizationId: null,
      workspaceIds: [workspaceId],
      invitationEmails: [],
    })

    expect(requirement.migratedPendingSeats).toBe(0)
    expect(requirement.requiredSeats).toBe(1)
  })

  it('counts a new invitee once when the organization already holds their invitation in another letter case', async () => {
    const ownerId = await createUser()
    const organizationId = await createOrganizationWith(ownerId)
    const inviteeEmail = `invitee-${generateId()}@sponsored.test`
    await db.insert(invitation).values({
      id: generateId(),
      email: inviteeEmail.toUpperCase(),
      inviterId: ownerId,
      organizationId,
      role: 'member',
      token: generateId(),
      expiresAt: new Date(Date.now() + 7 * DAY_MS),
    })

    const requirement = await getIssuanceSeatRequirement({
      executor: db,
      organizationId,
      workspaceIds: [],
      invitationEmails: [inviteeEmail],
    })

    expect(requirement.pendingSeats).toBe(1)
    expect(requirement.newInvitationSeats).toBe(0)
    expect(requirement.requiredSeats).toBe(2)
  })

  it('counts an invitee whose only organization is their personal one, which joining retires', async () => {
    const ownerId = await createUser()
    const organizationId = await createOrganizationWith(ownerId)
    const inviteeId = await createUser()
    const personalId = `sponsored-personal-${generateId()}`
    await db.insert(organization).values({
      id: personalId,
      name: 'Personal',
      slug: personalId,
      kind: 'personal',
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    organizationIds.push(personalId)
    await db.insert(member).values({
      id: generateId(),
      userId: inviteeId,
      organizationId: personalId,
      role: 'owner',
      createdAt: new Date(),
    })

    const requirement = await getIssuanceSeatRequirement({
      executor: db,
      organizationId,
      workspaceIds: [],
      invitationEmails: [`${inviteeId}@sponsored.test`],
    })

    expect(requirement.newInvitationSeats).toBe(1)
    expect(requirement.requiredSeats).toBe(2)
  })
})

describe("the owner's personal workspaces", () => {
  it('moves only the workspaces the admin selected', async () => {
    const ownerId = await createUser()
    const selected = await personalWorkspace(ownerId)
    const unselected = await personalWorkspace(ownerId)
    const result = await issue(ownerId, 3, { workspaceIds: [selected] })

    await runIssueOperation(result.operationId)
    await runSetup(result.operationId)

    expect(await readWorkspaceOrganization(selected)).toBe(result.organizationId)
    expect(await readWorkspaceOrganization(unselected)).toBeNull()
  })

  it("refuses a selection that is not one of the owner's personal workspaces", async () => {
    const ownerId = await createUser()
    const someoneElse = await createUser()
    const theirs = await personalWorkspace(someoneElse)

    await expect(issue(ownerId, 3, { workspaceIds: [theirs] })).rejects.toThrow(
      IssuedSubscriptionError
    )
  })

  it('refuses seats that cannot hold the invitations a selected workspace carries', async () => {
    const ownerId = await createUser()
    const workspaceId = await personalWorkspace(ownerId)
    await pendingWorkspaceInvitation(ownerId, workspaceId)

    await expect(issue(ownerId, 1, { workspaceIds: [workspaceId] })).rejects.toThrow(
      'sponsor at least 2 seats'
    )
  })

  it('refuses inviting people without a workspace to invite them to', async () => {
    const ownerId = await createUser()

    await expect(
      issue(ownerId, 3, {
        invitations: [{ email: 'new-person@sponsored.test', role: 'member', permission: 'write' }],
      })
    ).rejects.toThrow('Select at least one workspace before inviting people')
  })

  it('holds a move that would take the organization past its sponsored seats', async () => {
    const ownerId = await createUser()
    const joinedLater = await createUser()
    const workspaceId = await personalWorkspace(ownerId)
    const result = await issue(ownerId, 2, { workspaceIds: [workspaceId] })
    await runIssueOperation(result.operationId)
    // After the issue, a second member fills the last seat and the workspace picks up an
    // invitation that would need a third.
    await db.insert(member).values({
      id: generateId(),
      userId: joinedLater,
      organizationId: result.organizationId,
      role: 'member',
      createdAt: new Date(),
    })
    await pendingWorkspaceInvitation(ownerId, workspaceId)

    await expect(runSetup(result.operationId)).rejects.toThrow('seat capacity')
    expect(await readWorkspaceOrganization(workspaceId)).toBeNull()
  })

  it('holds a move once the sponsorship ends before the move runs', async () => {
    const ownerId = await createUser()
    const workspaceId = await personalWorkspace(ownerId)
    const result = await issue(ownerId, 3, { workspaceIds: [workspaceId] })
    await runIssueOperation(result.operationId)
    await db
      .update(subscription)
      .set({ status: 'canceled', endedAt: new Date() })
      .where(eq(subscription.id, result.subscriptionId))

    await expect(runSetup(result.operationId)).rejects.toThrow(
      'no longer has an active subscription'
    )
    expect(await readWorkspaceOrganization(workspaceId)).toBeNull()
  })

  it("holds a move once the organization's ownership changes before the move runs", async () => {
    const ownerId = await createUser()
    const newOwnerId = await createUser()
    const workspaceId = await personalWorkspace(ownerId)
    const result = await issue(ownerId, 3, { workspaceIds: [workspaceId] })
    await runIssueOperation(result.operationId)
    await db
      .update(member)
      .set({ role: 'admin' })
      .where(and(eq(member.organizationId, result.organizationId), eq(member.userId, ownerId)))
    await db.insert(member).values({
      id: generateId(),
      userId: newOwnerId,
      organizationId: result.organizationId,
      role: 'owner',
      createdAt: new Date(),
    })

    await expect(runSetup(result.operationId)).rejects.toThrow('organization owner changed')
    expect(await readWorkspaceOrganization(workspaceId)).toBeNull()
  })

  it("keeps the moved workspace's collaborators out of its fixed seats", async () => {
    const ownerId = await createUser()
    const collaboratorId = await createUser()
    const workspaceId = await personalWorkspace(ownerId, [collaboratorId])
    const result = await issue(ownerId, 1, { workspaceIds: [workspaceId] })

    await runIssueOperation(result.operationId)
    await runSetup(result.operationId)

    expect(await readWorkspaceOrganization(workspaceId)).toBe(result.organizationId)
    expect(await isMemberOf(collaboratorId, result.organizationId)).toBe(false)
  })

  it('schedules the workspace sweep and member billing once when the issue runs again', async () => {
    const ownerId = await createUser()
    const workspaceId = await personalWorkspace(ownerId)
    const result = await issue(ownerId, 3, { workspaceIds: [workspaceId] })

    await runIssueOperation(result.operationId)
    await runIssueOperation(result.operationId)

    const events = await readSetupEvents(result.operationId)
    expect(events.map((event) => event.eventType).sort()).toEqual([
      'enterprise.move-workspace',
      'enterprise.reconcile-members',
    ])
  })
})
