/**
 * Subscription offers against real PostgreSQL, with Stripe replaced by an in-memory fake and the
 * mailer captured so each test claims with the token its email carried.
 *
 * Failure modes covered:
 * - a retried bulk issue creates offers twice, or a key is reused for another recipient;
 * - a bulk issue refused for a reused key still issues and emails its other offers;
 * - a retried keyed issue fails on checks that only a new offer needs;
 * - a guessed id, a wrong token, a resent offer's old token, an expired or revoked offer, or a
 *   signed-in account other than the recipient claims the offer;
 * - a recipient without a token claims on an email they never verified;
 * - two accepts of one offer create two organizations or two issue operations;
 * - a revoke and an accept both succeed;
 * - a claimant already in an organization, bringing a workspace they do not own, or needing more
 *   seats than the offer has, consumes the offer;
 * - an accepted sponsored Team is issued on other terms than the offer's;
 * - an accepted Enterprise offer starts its issue with other terms, anchor date, workspaces or
 *   invitations than the offer and the claim chose;
 * - the table admits a claimed row without its claim, a claim window past the sponsorship, a paid
 *   offer without a price, or Enterprise limits on a Team offer;
 * - the admin routes act without the admin key, or accept terms the contract refuses;
 * - a claim's setup reads as ready before every chosen workspace moved (an archived one moving
 *   first included), opens an archived workspace, hides a retrying or failed step, keeps an
 *   ended issue pending forever, or fails on another claim's move.
 */
import { db } from '@sim/db'
import {
  auditLog,
  invitation,
  invitationWorkspaceGrant,
  issuedSubscriptionOffer,
  member,
  organization,
  outboxEvent,
  permissions,
  project,
  session,
  subscription,
  user,
  workspace,
} from '@sim/db/schema'
import { createRouteContext } from '@sim/testing/helpers/http'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { stripeBillingFake as stripeFake } from '@sim/testing/mocks/stripe-billing.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, gte, inArray, or, sql } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '@/lib/core/config/env'

const { restoreEnvironment } = vi.hoisted(() => {
  const fixture: Record<string, string> = {
    STRIPE_PRICE_TEAM_25_MO: 'price_team_pro_tier_month',
    STRIPE_PRICE_TEAM_100_MO: 'price_team_max_tier_month',
    ADMIN_API_KEY: 'offers-integration-admin-key',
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
vi.mock('@/lib/core/config/env-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/env-flags')>()),
  isBillingEnabled: true,
}))
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/lib/messaging/email/verification', () => ({
  isEmailVerificationEffectivelyEnabled: () => true,
}))

import { NextRequest } from 'next/server'
import type { AdminSubscriptionOfferTerms } from '@/lib/api/contracts/v1/admin/subscription-offers'
import {
  ENTERPRISE_PROVISION_EVENT_TYPE,
  ENTERPRISE_WORKSPACE_MOVE_EVENT_TYPE,
} from '@/lib/billing/enterprise-outbox-events'
import { ENTERPRISE_OWNER_ACTIVATION_EVENT_TYPE } from '@/lib/billing/enterprise-owner-claim-events'
import { enterpriseIssuanceOutboxHandlers } from '@/lib/billing/enterprise-provisioning'
import {
  acceptSubscriptionOffer,
  getSubscriptionOfferDetails,
  issueSubscriptionOffers,
  resendSubscriptionOffer,
  revokeSubscriptionOffer,
  SubscriptionOfferEmailMismatchError,
  subscriptionOfferOutboxHandlers,
} from '@/lib/billing/issued-subscriptions/offers'
import { SUBSCRIPTION_OFFER_EMAIL_EVENT_TYPE } from '@/lib/billing/issued-subscriptions/offers/events'
import { SPONSORED_TEAM_ISSUE_EVENT_TYPE } from '@/lib/billing/sponsorships/constants'
import { issueSponsoredTeamInStripe } from '@/lib/billing/sponsorships/team-issue'
import { POST as resendOfferRoute } from '@/app/api/v1/admin/dashboard/subscription-offers/[id]/resend/route'
import { POST as revokeOfferRoute } from '@/app/api/v1/admin/dashboard/subscription-offers/[id]/revoke/route'
import { POST as reviewOfferRoute } from '@/app/api/v1/admin/dashboard/subscription-offers/review/route'
import {
  GET as listOffersRoute,
  POST as issueOffersRoute,
} from '@/app/api/v1/admin/dashboard/subscription-offers/route'

const DAY_MS = 86_400_000
const ADMIN_KEY = 'offers-integration-admin-key'
const ACTOR = { id: null, name: 'Offers Test', email: 'offers-admin@offers.test' }
const testStartedAt = new Date()
const userIds: string[] = []
const offerIds: string[] = []

interface TestUser {
  id: string
  email: string
  name: string
}

async function createUser({ verified = true }: { verified?: boolean } = {}): Promise<TestUser> {
  const id = `offers-${generateId()}`
  const email = `${id}@offers.test`
  const now = new Date()
  await db.insert(user).values({
    id,
    name: 'Offer Recipient',
    email,
    emailVerified: verified,
    createdAt: now,
    updatedAt: now,
  })
  userIds.push(id)
  return { id, email, name: 'Offer Recipient' }
}

function inDays(days: number): string {
  // On a whole second, as a sponsorship's end is stored.
  return new Date(Math.floor((Date.now() + days * DAY_MS) / 1000) * 1000).toISOString()
}

function teamTerms(email: string, overrides: Partial<AdminSubscriptionOfferTerms> = {}) {
  return {
    kind: 'sponsored',
    plan: 'pro_for_teams',
    email,
    seats: 3,
    endsAt: inDays(60),
    invitations: [],
    ...overrides,
  } as AdminSubscriptionOfferTerms
}

function paidTerms(email: string, overrides: Partial<AdminSubscriptionOfferTerms> = {}) {
  return {
    kind: 'paid',
    plan: 'enterprise',
    email,
    seats: 5,
    organizationName: 'Paid Enterprise Co',
    invoiceAmountUsd: 1200,
    billingInterval: 'year',
    pausePaymentCollection: false,
    usageLimitCredits: 500_000,
    invitations: [],
    ...overrides,
  } as AdminSubscriptionOfferTerms
}

/** Issues one offer and returns it with the token its email carried. */
async function offer(terms: AdminSubscriptionOfferTerms) {
  const [issued] = await issueSubscriptionOffers({ offers: [terms], actor: ACTOR })
  offerIds.push(issued.id)
  return { ...issued, token: await deliverEmail(issued.id) }
}

/** Runs the offer's newest email event as the outbox worker would and reads its claim token. */
async function deliverEmail(offerId: string): Promise<string> {
  const [event] = await db
    .select()
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, SUBSCRIPTION_OFFER_EMAIL_EVENT_TYPE),
        sql`${outboxEvent.payload} ->> 'offerId' = ${offerId}`
      )
    )
    .orderBy(sql`${outboxEvent.createdAt} desc`)
    .limit(1)
  if (!event) throw new Error('offer email not enqueued')
  emailMailerMockFns.mockSendEmail.mockClear()
  let payload = event.payload as Record<string, unknown>
  await subscriptionOfferOutboxHandlers[SUBSCRIPTION_OFFER_EMAIL_EVENT_TYPE](payload, {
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
  const html = String(emailMailerMockFns.mockSendEmail.mock.calls.at(-1)?.[0]?.html ?? '')
  const match = html.match(new RegExp(`/offers/claim/${offerId}\\?token=([^"&<\\s]+)`))
  if (!match) throw new Error('offer email carried no claim link')
  return decodeURIComponent(match[1])
}

function accept(
  claimant: TestUser,
  offerId: string,
  token: string | null,
  workspaceIds: string[] = []
) {
  return acceptSubscriptionOffer({
    offerId,
    token,
    userId: claimant.id,
    userEmail: claimant.email,
    userName: claimant.name,
    workspaceIds,
  })
}

async function readOffer(id: string) {
  const [row] = await db
    .select()
    .from(issuedSubscriptionOffer)
    .where(eq(issuedSubscriptionOffer.id, id))
  if (!row) throw new Error('offer row missing')
  return row
}

async function memberships(userId: string) {
  return db
    .select({ organizationId: member.organizationId, role: member.role })
    .from(member)
    .where(eq(member.userId, userId))
}

async function personalWorkspace(
  ownerId: string,
  collaboratorIds: string[] = [],
  workspaceId = generateId()
) {
  const projectId = generateId()
  await db.insert(project).values({ id: projectId, name: 'Personal', ownerId })
  await db.insert(workspace).values({
    id: workspaceId,
    projectId,
    name: 'Personal workspace',
    ownerId,
    billedAccountUserId: ownerId,
  })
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

/** A pending internal invitation to one of the claimant's workspaces, which claiming carries. */
async function pendingWorkspaceInvitation(ownerId: string, workspaceId: string) {
  const invitationId = generateId()
  await db.insert(invitation).values({
    id: invitationId,
    kind: 'workspace',
    email: `invitee-${generateId()}@offers.test`,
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

async function issueEventsFor(operationId: string) {
  return db.select().from(outboxEvent).where(eq(outboxEvent.id, operationId))
}

/** Runs a sponsored Team issue operation as the outbox worker would. */
async function runTeamIssue(operationId: string) {
  const [event] = await issueEventsFor(operationId)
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

/** Marks an outbox step as the worker would leave it after running it. */
async function setStep(eventId: string, status: string, lastError: string | null = null) {
  await db.update(outboxEvent).set({ status, lastError }).where(eq(outboxEvent.id, eventId))
}

/** The workspace moves an issue operation scheduled, keyed by workspace. */
async function workspaceMoves(operationId: string) {
  const rows = await db
    .select()
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, ENTERPRISE_WORKSPACE_MOVE_EVENT_TYPE),
        sql`${outboxEvent.payload} ->> 'provisioningOperationId' = ${operationId}`
      )
    )
  return new Map(rows.map((row) => [(row.payload as { workspaceId: string }).workspaceId, row]))
}

/**
 * Runs one scheduled workspace move as the outbox worker would, completing it. Throws when the
 * handler defers it behind an earlier move, which the worker would leave pending.
 */
async function runWorkspaceMove(event: typeof outboxEvent.$inferSelect) {
  let payload = event.payload as Record<string, unknown>
  const result = await enterpriseIssuanceOutboxHandlers[ENTERPRISE_WORKSPACE_MOVE_EVENT_TYPE](
    payload,
    {
      eventId: event.id,
      eventType: event.eventType,
      attempts: 0,
      maxAttempts: 10,
      signal: new AbortController().signal,
      checkpointPayload: async (patch) => {
        payload = { ...payload, ...patch }
        await db.update(outboxEvent).set({ payload }).where(eq(outboxEvent.id, event.id))
      },
    }
  )
  if (result) throw new Error(`workspace move deferred: ${result.reason}`)
  await setStep(event.id, 'completed')
}

async function archivedPersonalWorkspace(ownerId: string, workspaceId = generateId()) {
  await personalWorkspace(ownerId, [], workspaceId)
  await db.update(workspace).set({ archivedAt: new Date() }).where(eq(workspace.id, workspaceId))
  return workspaceId
}

/** Claims a sponsored Team offer bringing `workspaceIds` and returns how to read its setup. */
async function claimTeam(workspaceIds: (recipient: TestUser) => Promise<string[]>) {
  const recipient = await createUser()
  const chosen = await workspaceIds(recipient)
  const issued = await offer(teamTerms(recipient.email))
  const result = await accept(recipient, issued.id, issued.token, chosen)
  if (!result.success) throw new Error(`accept failed: ${result.kind}`)
  const claimed = await readOffer(issued.id)
  if (!claimed.issueOperationId) throw new Error('claim incomplete')
  const operationId = claimed.issueOperationId
  return {
    offerId: issued.id,
    operationId,
    setup: async () =>
      (
        await getSubscriptionOfferDetails({
          offerId: issued.id,
          token: issued.token,
          userId: recipient.id,
          userEmail: recipient.email,
        })
      )?.setup,
    /** Runs the Stripe issue to completion, which schedules the workspace moves. */
    issue: async () => {
      await runTeamIssue(operationId)
      await setStep(operationId, 'completed')
    },
  }
}

function adminRequest(
  path: string,
  method: string,
  body?: unknown,
  key: string | null = ADMIN_KEY
) {
  return new NextRequest(`http://localhost/api/v1/admin/dashboard/subscription-offers${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(key ? { 'x-admin-key': key } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

beforeEach(() => {
  stripeFake.reset()
  emailMailerMockFns.mockSendEmail.mockReset()
  emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })
})

afterAll(async () => {
  try {
    const offers =
      offerIds.length > 0
        ? await db
            .select({ organizationId: issuedSubscriptionOffer.organizationId })
            .from(issuedSubscriptionOffer)
            .where(inArray(issuedSubscriptionOffer.id, offerIds))
        : []
    const owned =
      userIds.length > 0
        ? await db
            .select({ organizationId: member.organizationId })
            .from(member)
            .where(inArray(member.userId, userIds))
        : []
    const organizationIds = [
      ...new Set(
        [...offers, ...owned].flatMap((row) => (row.organizationId ? [row.organizationId] : []))
      ),
    ]
    if (offerIds.length > 0) {
      await db.delete(issuedSubscriptionOffer).where(inArray(issuedSubscriptionOffer.id, offerIds))
    }
    if (userIds.length > 0) {
      await db.delete(invitation).where(inArray(invitation.inviterId, userIds))
      await db.delete(workspace).where(inArray(workspace.ownerId, userIds))
      await db.delete(project).where(inArray(project.ownerId, userIds))
    }
    if (organizationIds.length > 0) {
      await db.delete(subscription).where(inArray(subscription.referenceId, organizationIds))
      await db.delete(organization).where(inArray(organization.id, organizationIds))
    }
    await db.delete(outboxEvent).where(gte(outboxEvent.createdAt, testStartedAt))
    // Audit rows this suite's offers, claims and issues wrote, by the offers, organizations and
    // users they name as resource, actor or organization.
    const auditedIds = [...offerIds, ...organizationIds, ...userIds]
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
    Object.assign(env, { SPONSORED_SUBSCRIPTIONS: previousSponsoredSubscriptions })
  }
})

describe('issuing offers', () => {
  it('returns the existing offers when a bulk issue is retried with the same keys', async () => {
    const first = await createUser()
    const second = await createUser()
    const terms = [
      teamTerms(first.email, { issuanceKey: `retry-${generateId()}` }),
      teamTerms(second.email, { issuanceKey: `retry-${generateId()}` }),
    ]
    const issued = await issueSubscriptionOffers({ offers: terms, actor: ACTOR })
    offerIds.push(...issued.map((entry) => entry.id))
    const retried = await issueSubscriptionOffers({ offers: terms, actor: ACTOR })

    expect(issued.map((entry) => entry.created)).toEqual([true, true])
    expect(retried.map((entry) => entry.created)).toEqual([false, false])
    expect(retried.map((entry) => entry.id)).toEqual(issued.map((entry) => entry.id))
    const rows = await db
      .select({ id: issuedSubscriptionOffer.id })
      .from(issuedSubscriptionOffer)
      .where(
        inArray(
          issuedSubscriptionOffer.recipientEmail,
          terms.map((entry) => entry.email)
        )
      )
    expect(rows).toHaveLength(2)
    const emails = await db
      .select({ id: outboxEvent.id })
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.eventType, SUBSCRIPTION_OFFER_EMAIL_EVENT_TYPE),
          inArray(
            sql`${outboxEvent.payload} ->> 'offerId'`,
            issued.map((entry) => entry.id)
          )
        )
      )
    expect(emails).toHaveLength(2)
  })

  it('refuses a key reused for another recipient', async () => {
    const first = await createUser()
    const second = await createUser()
    const issuanceKey = `reuse-${generateId()}`
    const [issued] = await issueSubscriptionOffers({
      offers: [teamTerms(first.email, { issuanceKey })],
      actor: ACTOR,
    })
    offerIds.push(issued.id)

    await expect(
      issueSubscriptionOffers({ offers: [teamTerms(second.email, { issuanceKey })], actor: ACTOR })
    ).rejects.toThrow(/already used for a different offer/)
  })
  it('issues nothing when one key in a bulk call was used for another recipient', async () => {
    const first = await createUser()
    const second = await createUser()
    const fresh = await createUser()
    const issuanceKey = `bulk-reuse-${generateId()}`
    const [issued] = await issueSubscriptionOffers({
      offers: [teamTerms(first.email, { issuanceKey })],
      actor: ACTOR,
    })
    offerIds.push(issued.id)

    await expect(
      issueSubscriptionOffers({
        offers: [teamTerms(fresh.email), teamTerms(second.email, { issuanceKey })],
        actor: ACTOR,
      })
    ).rejects.toThrow(/already used for a different offer/)
    const rows = await db
      .select({ id: issuedSubscriptionOffer.id })
      .from(issuedSubscriptionOffer)
      .where(eq(issuedSubscriptionOffer.recipientEmail, fresh.email))
    expect(rows).toEqual([])
  })

  it('returns a keyed offer again after its invitee joined another organization', async () => {
    const recipient = await createUser()
    const invitee = await createUser()
    const terms = teamTerms(recipient.email, {
      issuanceKey: `replay-${generateId()}`,
      invitations: [{ email: invitee.email, role: 'member', permission: 'write' }],
    })
    const [issued] = await issueSubscriptionOffers({ offers: [terms], actor: ACTOR })
    offerIds.push(issued.id)
    const elsewhere = await offer(teamTerms(invitee.email))
    expect(await accept(invitee, elsewhere.id, elsewhere.token)).toMatchObject({ success: true })

    const [replayed] = await issueSubscriptionOffers({ offers: [terms], actor: ACTOR })

    expect(replayed).toMatchObject({ id: issued.id, created: false })
  })
})

describe('proving the inbox', () => {
  it('refuses a wrong token and hides the offer from it', async () => {
    const recipient = await createUser()
    const issued = await offer(teamTerms(recipient.email))

    expect(await accept(recipient, issued.id, 'not-the-token')).toMatchObject({
      success: false,
      kind: 'invalid-token',
    })
    expect(
      await getSubscriptionOfferDetails({
        offerId: issued.id,
        token: 'not-the-token',
        userId: recipient.id,
        userEmail: recipient.email,
      })
    ).toBeNull()
    expect((await readOffer(issued.id)).status).toBe('open')
  })

  it("retires a resent offer's old token", async () => {
    const recipient = await createUser()
    const issued = await offer(teamTerms(recipient.email))
    await resendSubscriptionOffer(issued.id, ACTOR)
    const newToken = await deliverEmail(issued.id)

    expect(newToken).not.toBe(issued.token)
    expect(await accept(recipient, issued.id, issued.token)).toMatchObject({
      success: false,
      kind: 'invalid-token',
    })
    expect(await accept(recipient, issued.id, newToken)).toMatchObject({ success: true })
  })

  it('refuses an expired offer', async () => {
    const recipient = await createUser()
    const issued = await offer(teamTerms(recipient.email))
    await db
      .update(issuedSubscriptionOffer)
      .set({ claimExpiresAt: new Date(Date.now() - 60_000) })
      .where(eq(issuedSubscriptionOffer.id, issued.id))

    expect(await accept(recipient, issued.id, issued.token)).toMatchObject({
      success: false,
      kind: 'expired',
    })
    expect(await memberships(recipient.id)).toEqual([])
  })

  it('refuses a revoked offer', async () => {
    const recipient = await createUser()
    const issued = await offer(teamTerms(recipient.email))
    await revokeSubscriptionOffer(issued.id, ACTOR)

    expect(await accept(recipient, issued.id, issued.token)).toMatchObject({
      success: false,
      kind: 'revoked',
    })
  })

  it('refuses a signed-in account other than the recipient, even with the link', async () => {
    const recipient = await createUser()
    const other = await createUser()
    const issued = await offer(teamTerms(recipient.email))

    expect(await accept(other, issued.id, issued.token)).toMatchObject({
      success: false,
      kind: 'email-mismatch',
    })
    await expect(
      getSubscriptionOfferDetails({
        offerId: issued.id,
        token: issued.token,
        userId: other.id,
        userEmail: other.email,
      })
    ).rejects.toBeInstanceOf(SubscriptionOfferEmailMismatchError)
    expect((await readOffer(issued.id)).status).toBe('open')
  })

  it('claims without a token only on a verified email', async () => {
    const unverified = await createUser({ verified: false })
    const pending = await offer(teamTerms(unverified.email))
    expect(await accept(unverified, pending.id, null)).toMatchObject({
      success: false,
      kind: 'invalid-token',
    })

    const verified = await createUser()
    const open = await offer(teamTerms(verified.email))
    expect(await accept(verified, open.id, null)).toMatchObject({ success: true })
  })

  it('verifies an unverified account that claims with the link', async () => {
    const recipient = await createUser({ verified: false })
    const issued = await offer(teamTerms(recipient.email))

    expect(await accept(recipient, issued.id, issued.token)).toMatchObject({ success: true })
    const [row] = await db
      .select({ emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.id, recipient.id))
    expect(row?.emailVerified).toBe(true)
  })

  it('signs out the other sessions of an account the link first verifies', async () => {
    const recipient = await createUser({ verified: false })
    const issued = await offer(teamTerms(recipient.email))
    const now = new Date()
    const [claiming, other] = [generateId(), generateId()]
    await db.insert(session).values(
      [claiming, other].map((id) => ({
        id,
        token: generateId(),
        userId: recipient.id,
        expiresAt: new Date(now.getTime() + 3_600_000),
        createdAt: now,
        updatedAt: now,
      }))
    )

    expect(
      await acceptSubscriptionOffer({
        offerId: issued.id,
        token: issued.token,
        userId: recipient.id,
        sessionId: claiming,
        userEmail: recipient.email,
        userName: recipient.name,
        workspaceIds: [],
      })
    ).toMatchObject({ success: true })
    expect(
      await db.select({ id: session.id }).from(session).where(eq(session.userId, recipient.id))
    ).toEqual([{ id: claiming }])
  })
})

describe('accepting once', () => {
  it('creates one organization and one issue operation when accepted twice at once', async () => {
    const recipient = await createUser()
    const issued = await offer(teamTerms(recipient.email))

    const results = await Promise.all([
      accept(recipient, issued.id, issued.token),
      accept(recipient, issued.id, issued.token),
    ])

    expect(results.map((result) => result.success)).toEqual([true, true])
    expect(await memberships(recipient.id)).toHaveLength(1)
    const operations = await db
      .select({ id: outboxEvent.id })
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.eventType, SPONSORED_TEAM_ISSUE_EVENT_TYPE),
          sql`${outboxEvent.payload} ->> 'ownerUserId' = ${recipient.id}`
        )
      )
    expect(operations).toHaveLength(1)
    expect((await readOffer(issued.id)).issueOperationId).toBe(operations[0]?.id)
  })

  it('lets either a revoke or an accept win a race, never both', async () => {
    const recipient = await createUser()
    const issued = await offer(teamTerms(recipient.email))

    const [revoked, accepted] = await Promise.allSettled([
      revokeSubscriptionOffer(issued.id, ACTOR),
      accept(recipient, issued.id, issued.token),
    ])

    const row = await readOffer(issued.id)
    const claimed = accepted.status === 'fulfilled' && accepted.value.success
    expect(claimed).toBe(revoked.status === 'rejected')
    expect(row.status).toBe(claimed ? 'claimed' : 'revoked')
    expect(await memberships(recipient.id)).toHaveLength(claimed ? 1 : 0)
  })

  it('refuses another account claiming an offer already claimed', async () => {
    const recipient = await createUser({ verified: false })
    const issued = await offer(teamTerms(recipient.email))
    expect(await accept(recipient, issued.id, issued.token)).toMatchObject({ success: true })

    await db.update(user).set({ emailVerified: true }).where(eq(user.id, recipient.id))
    const impostor = { ...(await createUser()), email: recipient.email }
    expect(await accept(impostor, issued.id, issued.token)).toMatchObject({
      success: false,
      kind: 'already-claimed',
    })
  })
})

describe('refusals that leave the offer open', () => {
  it('refuses a claimant already in an organization', async () => {
    const recipient = await createUser()
    const first = await offer(teamTerms(recipient.email))
    expect(await accept(recipient, first.id, first.token)).toMatchObject({ success: true })

    const second = await offer(teamTerms(recipient.email))
    expect(await accept(recipient, second.id, second.token)).toMatchObject({
      success: false,
      kind: 'already-in-organization',
    })
    expect((await readOffer(second.id)).status).toBe('open')
  })

  it('refuses a workspace the claimant does not own', async () => {
    const recipient = await createUser()
    const stranger = await createUser()
    const foreign = await personalWorkspace(stranger.id)
    const issued = await offer(teamTerms(recipient.email))

    expect(await accept(recipient, issued.id, issued.token, [foreign])).toMatchObject({
      success: false,
      kind: 'invalid-workspace-selection',
    })
    expect((await readOffer(issued.id)).status).toBe('open')
    expect(await memberships(recipient.id)).toEqual([])
  })

  it('refuses workspaces whose pending invitations need more seats than the offer has', async () => {
    const recipient = await createUser()
    const crowded = await personalWorkspace(recipient.id)
    await pendingWorkspaceInvitation(recipient.id, crowded)
    await pendingWorkspaceInvitation(recipient.id, crowded)
    const issued = await offer(teamTerms(recipient.email, { seats: 2 }))

    expect(await accept(recipient, issued.id, issued.token, [crowded])).toMatchObject({
      success: false,
      kind: 'insufficient-seats',
    })
    expect((await readOffer(issued.id)).status).toBe('open')
    expect(await memberships(recipient.id)).toEqual([])
  })

  it('refuses more workspaces than invitations can reach when the offer invites people', async () => {
    const recipient = await createUser()
    const workspaces: string[] = []
    for (let index = 0; index < 51; index++) workspaces.push(await personalWorkspace(recipient.id))
    const issued = await offer(
      paidTerms(recipient.email, {
        seats: 3,
        invitations: [
          { email: `invitee-${generateId()}@offers.test`, role: 'member', permission: 'write' },
        ],
      })
    )

    const details = await getSubscriptionOfferDetails({
      offerId: issued.id,
      token: issued.token,
      userId: recipient.id,
      userEmail: recipient.email,
    })
    expect(details?.acceptanceReview).toMatchObject({
      canAccept: true,
      reason: expect.stringContaining('at most 50 workspaces'),
    })
    expect(await accept(recipient, issued.id, issued.token, workspaces)).toMatchObject({
      success: false,
      kind: 'workspace-invitation-limit',
    })
    expect((await readOffer(issued.id)).status).toBe('open')
  })

  it('never names the invitees who joined another organization to the claimant', async () => {
    const recipient = await createUser()
    const invitee = await createUser()
    const issued = await offer(
      teamTerms(recipient.email, {
        invitations: [{ email: invitee.email, role: 'member', permission: 'write' }],
      })
    )
    const elsewhere = await offer(teamTerms(invitee.email))
    expect(await accept(invitee, elsewhere.id, elsewhere.token)).toMatchObject({ success: true })
    const workspace = await personalWorkspace(recipient.id)

    const details = await getSubscriptionOfferDetails({
      offerId: issued.id,
      token: issued.token,
      userId: recipient.id,
      userEmail: recipient.email,
    })
    const claimed = await accept(recipient, issued.id, issued.token, [workspace])

    expect(details?.acceptanceReview?.canAccept).toBe(false)
    expect(details?.acceptanceReview?.reason).toContain('ask the Sim team to update the offer')
    expect(claimed).toMatchObject({ success: false, kind: 'setup-blocked' })
    expect(JSON.stringify([details, claimed])).not.toContain(invitee.email)
  })
})

describe('the setup a claim reports', () => {
  it('stays pending until every chosen workspace has moved, then names the active one', async () => {
    let active = ''
    let archived = ''
    const claim = await claimTeam(async (recipient) => {
      // The selection is stored and moved in id order, so these ids put the archived workspace first.
      archived = await archivedPersonalWorkspace(recipient.id, `a-${generateId()}`)
      active = await personalWorkspace(recipient.id, [], `b-${generateId()}`)
      return [active, archived]
    })
    expect(await claim.setup()).toEqual({ status: 'pending', workspaceId: null })

    await claim.issue()
    expect(await claim.setup()).toEqual({ status: 'pending', workspaceId: null })

    const moves = await workspaceMoves(claim.operationId)
    const archivedMove = moves.get(archived)
    const activeMove = moves.get(active)
    if (!archivedMove || !activeMove) throw new Error('workspace moves not scheduled')
    await runWorkspaceMove(archivedMove)
    expect(await claim.setup()).toEqual({ status: 'pending', workspaceId: null })

    await runWorkspaceMove(activeMove)
    expect(await claim.setup()).toEqual({ status: 'ready', workspaceId: active })
  })

  it('names no workspace to open when the claim brought only archived ones', async () => {
    const claim = await claimTeam(async (recipient) => [
      await archivedPersonalWorkspace(recipient.id),
    ])
    await claim.issue()
    for (const move of (await workspaceMoves(claim.operationId)).values()) {
      await runWorkspaceMove(move)
    }
    expect(await claim.setup()).toEqual({ status: 'ready', workspaceId: null })
  })

  it('reports failed when the issue completed without applying because the sponsorship ended', async () => {
    const claim = await claimTeam(async (recipient) => [await personalWorkspace(recipient.id)])
    await setStep(claim.operationId, 'completed')
    expect(await claim.setup()).toEqual({ status: 'failed', workspaceId: null })
  })

  it('reports a backfilled claim still on its activation step as unfinished', async () => {
    const claim = await claimTeam(async (recipient) => [await personalWorkspace(recipient.id)])
    const activationId = generateId()
    await db.insert(outboxEvent).values({
      id: activationId,
      eventType: ENTERPRISE_OWNER_ACTIVATION_EVENT_TYPE,
      payload: { claimId: claim.offerId },
    })
    await db
      .update(issuedSubscriptionOffer)
      .set({ issueOperationId: activationId })
      .where(eq(issuedSubscriptionOffer.id, claim.offerId))
    expect(await claim.setup()).toEqual({ status: 'pending', workspaceId: null })

    await setStep(activationId, 'pending', 'Stripe request timed out')
    expect(await claim.setup()).toEqual({ status: 'retrying', workspaceId: null })

    await setStep(activationId, 'dead_letter', 'Stripe rejected the subscription')
    expect(await claim.setup()).toEqual({ status: 'failed', workspaceId: null })
  })

  it('reports retrying, then failed, as the Stripe issue fails and runs out of retries', async () => {
    const claim = await claimTeam(async (recipient) => [await personalWorkspace(recipient.id)])
    await setStep(claim.operationId, 'pending', 'Stripe request timed out')
    expect(await claim.setup()).toEqual({ status: 'retrying', workspaceId: null })

    await setStep(claim.operationId, 'dead_letter', 'Stripe rejected the subscription')
    expect(await claim.setup()).toEqual({ status: 'failed', workspaceId: null })
  })

  it("reports failed when a workspace move runs out of retries, without failing another claim's setup", async () => {
    const failing = await claimTeam(async (recipient) => [await personalWorkspace(recipient.id)])
    const other = await claimTeam(async (recipient) => [await personalWorkspace(recipient.id)])
    await failing.issue()
    await other.issue()
    const [failedMove] = (await workspaceMoves(failing.operationId)).values()
    if (!failedMove) throw new Error('workspace move not scheduled')
    await setStep(failedMove.id, 'dead_letter', 'Workspace move failed')

    expect(await failing.setup()).toEqual({ status: 'failed', workspaceId: null })
    expect(await other.setup()).toEqual({ status: 'pending', workspaceId: null })
  })
})

describe('the issue an accept starts', () => {
  it("issues a sponsored Team on the offer's terms", async () => {
    const recipient = await createUser()
    const endsAt = inDays(45)
    const issued = await offer(
      teamTerms(recipient.email, { plan: 'max_for_teams', seats: 4, endsAt })
    )
    const result = await accept(recipient, issued.id, issued.token)
    if (!result.success) throw new Error(`accept failed: ${result.kind}`)
    const claimed = await readOffer(issued.id)
    if (!claimed.issueOperationId || !claimed.organizationId) throw new Error('claim incomplete')

    await runTeamIssue(claimed.issueOperationId)

    const [row] = await db
      .select()
      .from(subscription)
      .where(eq(subscription.referenceId, claimed.organizationId))
    expect(row).toMatchObject({ plan: 'team_25000', seats: 4, status: 'active' })
    expect(stripeFake.state.subscriptions[0]).toMatchObject({
      cancel_at: Math.floor(new Date(endsAt).getTime() / 1000),
    })
    expect(await memberships(recipient.id)).toEqual([
      { organizationId: claimed.organizationId, role: 'owner' },
    ])
  })

  it('leaves a sponsored offer open while sponsorships are turned off', async () => {
    const recipient = await createUser()
    const issued = await offer(teamTerms(recipient.email, { endsAt: inDays(45) }))
    Object.assign(env, { SPONSORED_SUBSCRIPTIONS: false })
    try {
      const result = await accept(recipient, issued.id, issued.token)
      expect(result).toMatchObject({ success: false, kind: 'unavailable' })
    } finally {
      Object.assign(env, { SPONSORED_SUBSCRIPTIONS: true })
    }
    expect(await readOffer(issued.id)).toMatchObject({ status: 'open', issueOperationId: null })
    expect(await memberships(recipient.id)).toEqual([])
  })

  it("starts a paid Enterprise issue on the offer's contract, anchored on the accept date", async () => {
    const recipient = await createUser()
    const chosen = await personalWorkspace(recipient.id)
    const invitee = `invitee-${generateId()}@offers.test`
    const issued = await offer(
      paidTerms(recipient.email, {
        invoiceAmountUsd: 1234.56,
        billingInterval: 'month',
        concurrencyLimit: 40,
        invitations: [{ email: invitee, role: 'admin', permission: 'admin' }],
      })
    )

    const result = await accept(recipient, issued.id, issued.token, [chosen])
    expect(result).toMatchObject({ success: true })
    const claimed = await readOffer(issued.id)
    const [event] = await issueEventsFor(claimed.issueOperationId ?? '')
    if (!event) throw new Error('issue operation not enqueued')
    expect(event.eventType).toBe(ENTERPRISE_PROVISION_EVENT_TYPE)
    const request = (event.payload as { request: Record<string, unknown> }).request
    expect(request).toMatchObject({
      ownerUserId: recipient.id,
      organizationId: claimed.organizationId,
      invoiceAmountCents: 123_456,
      billingInterval: 'month',
      reportingPeriodAnchorDate: claimed.claimedAt?.toISOString().slice(0, 10),
      usageLimitCredits: 500_000,
      concurrencyLimit: 40,
      seats: 5,
      workspaceIds: [chosen],
      invitations: [{ email: invitee, role: 'admin', permission: 'admin' }],
    })
    expect(request.sponsorshipEndsAt).toBeUndefined()
    const [org] = await db
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, claimed.organizationId ?? ''))
    expect(org?.name).toBe('Paid Enterprise Co')
  })

  it('creates a default workspace for a claimant who brings none', async () => {
    const recipient = await createUser()
    const issued = await offer(paidTerms(recipient.email))

    expect(await accept(recipient, issued.id, issued.token)).toMatchObject({ success: true })
    const claimed = await readOffer(issued.id)
    const [event] = await issueEventsFor(claimed.issueOperationId ?? '')
    if (!event) throw new Error('issue operation not enqueued')
    const request = (event.payload as { request: { workspaceIds: string[] } }).request
    const owned = await db
      .select({ id: workspace.id })
      .from(workspace)
      .where(eq(workspace.ownerId, recipient.id))
    expect(request.workspaceIds).toEqual(owned.map((row) => row.id))
    expect(owned).toHaveLength(1)
  })

  it('starts a sponsored Enterprise issue with its allowance and end date', async () => {
    const recipient = await createUser()
    const endsAt = inDays(90)
    const issued = await offer({
      kind: 'sponsored',
      plan: 'enterprise',
      email: recipient.email,
      seats: 10,
      endsAt,
      usageLimitCredits: 20_000,
      invitations: [],
    } as AdminSubscriptionOfferTerms)

    expect(await accept(recipient, issued.id, issued.token)).toMatchObject({ success: true })
    const claimed = await readOffer(issued.id)
    const [event] = await issueEventsFor(claimed.issueOperationId ?? '')
    if (!event) throw new Error('issue operation not enqueued')
    expect(event.eventType).toBe(ENTERPRISE_PROVISION_EVENT_TYPE)
    expect((event.payload as { request: Record<string, unknown> }).request).toMatchObject({
      usageLimitCredits: 20_000,
      seats: 10,
      sponsorshipEndsAt: new Date(endsAt).toISOString(),
      billingInterval: 'month',
    })
  })
})

describe('the offer table', () => {
  const base = () => ({
    id: `offer-check-${generateId()}`,
    recipientEmail: `check-${generateId()}@offers.test`,
    seats: 2,
    tokenHash: 'a'.repeat(64),
    createdByActor: ACTOR,
  })

  async function violation(values: typeof issuedSubscriptionOffer.$inferInsert) {
    try {
      await db.insert(issuedSubscriptionOffer).values(values)
      offerIds.push(values.id)
    } catch (error) {
      const cause = (error as { cause?: { constraint_name?: string } }).cause ?? error
      return (cause as { constraint_name?: string }).constraint_name
    }
    return null
  }

  it('rejects a claimed row without its claim', async () => {
    expect(
      await violation({
        ...base(),
        kind: 'sponsored',
        plan: 'pro_for_teams',
        endsAt: new Date(Date.now() + 30 * DAY_MS),
        claimExpiresAt: new Date(Date.now() + 7 * DAY_MS),
        status: 'claimed',
      })
    ).toBe('issued_subscription_offer_claim_check')
  })

  it('rejects a claim window that reaches the end of the sponsorship', async () => {
    expect(
      await violation({
        ...base(),
        kind: 'sponsored',
        plan: 'pro_for_teams',
        endsAt: new Date(Date.now() + 3 * DAY_MS),
        claimExpiresAt: new Date(Date.now() + 3 * DAY_MS),
      })
    ).toBe('issued_subscription_offer_claim_window_check')
  })

  it('rejects a paid offer without a price', async () => {
    expect(
      await violation({
        ...base(),
        kind: 'paid',
        plan: 'enterprise',
        billingInterval: 'year',
        pausePaymentCollection: false,
        claimExpiresAt: new Date(Date.now() + 7 * DAY_MS),
      })
    ).toBe('issued_subscription_offer_contract_terms_check')
  })

  it('rejects Enterprise limits on a Team offer', async () => {
    expect(
      await violation({
        ...base(),
        kind: 'sponsored',
        plan: 'pro_for_teams',
        endsAt: new Date(Date.now() + 30 * DAY_MS),
        claimExpiresAt: new Date(Date.now() + 7 * DAY_MS),
        usageLimitCredits: 1000,
      })
    ).toBe('issued_subscription_offer_enterprise_terms_check')
  })
})

const noParams = createRouteContext({})

describe('the admin routes', () => {
  it('refuses a request without the admin key', async () => {
    const response = await issueOffersRoute(
      adminRequest('', 'POST', { offers: [teamTerms('nobody@offers.test')] }, null),
      noParams
    )
    expect(response.status).toBe(401)
    const listed = await listOffersRoute(adminRequest('', 'GET', undefined, 'wrong-key'), noParams)
    expect(listed.status).toBe(401)
  })

  it('refuses terms the contract does not allow', async () => {
    const recipient = await createUser()
    const tooManySeats = await issueOffersRoute(
      adminRequest('', 'POST', { offers: [teamTerms(recipient.email, { seats: 501 })] }),
      noParams
    )
    expect(tooManySeats.status).toBe(400)
    const noAllowance = await issueOffersRoute(
      adminRequest('', 'POST', {
        offers: [
          {
            kind: 'sponsored',
            plan: 'enterprise',
            email: recipient.email,
            seats: 5,
            endsAt: inDays(30),
          },
        ],
      }),
      noParams
    )
    expect(noAllowance.status).toBe(400)
    const paidTeam = await reviewOfferRoute(
      adminRequest('/review', 'POST', {
        kind: 'paid',
        plan: 'pro_for_teams',
        email: recipient.email,
        seats: 2,
        invoiceAmountUsd: 10,
      }),
      noParams
    )
    expect(paidTeam.status).toBe(400)
    const rows = await db
      .select({ id: issuedSubscriptionOffer.id })
      .from(issuedSubscriptionOffer)
      .where(eq(issuedSubscriptionOffer.recipientEmail, recipient.email))
    expect(rows).toEqual([])
  })

  it('issues, lists, resends and revokes through the admin key', async () => {
    const recipient = await createUser()
    const issued = await issueOffersRoute(
      adminRequest('', 'POST', { offers: [teamTerms(recipient.email)] }),
      noParams
    )
    expect(issued.status).toBe(200)
    const body = (await issued.json()) as { data: { offers: Array<{ id: string }> } }
    const offerId = body.data.offers[0]?.id ?? ''
    offerIds.push(offerId)

    const listed = await listOffersRoute(adminRequest('?status=open&limit=250', 'GET'), noParams)
    expect(listed.status).toBe(200)

    const params = { params: Promise.resolve({ id: offerId }) }
    expect(
      (await resendOfferRoute(adminRequest(`/${offerId}/resend`, 'POST'), params)).status
    ).toBe(200)
    expect(
      (await revokeOfferRoute(adminRequest(`/${offerId}/revoke`, 'POST'), params)).status
    ).toBe(200)
    expect((await readOffer(offerId)).status).toBe('revoked')
    const missing = { params: Promise.resolve({ id: `missing-${generateId()}` }) }
    expect((await resendOfferRoute(adminRequest('/missing/resend', 'POST'), missing)).status).toBe(
      404
    )
  })
})
