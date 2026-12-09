/**
 * The owner-claim backfill (script migration 0038) against real PostgreSQL, and the owner-claim
 * links already emailed before it ran.
 *
 * Failure modes covered:
 * - a claim lands in the wrong status (open, expired, revoked, claimed), or a claimed one loses its
 *   organization, owner or issue operation;
 * - a rerun rewrites rows it already copied;
 * - a rerun misses a revoke that landed on a claim still copied as open;
 * - an unreadable claim is skipped silently instead of failing with its id;
 * - an owner-claim link emailed before the backfill no longer claims the offer after the redirect;
 * - while the old release still serves after the first pass, a claim it revokes or accepts is
 *   claimed again through the offer, a provisioning operation it starts never reaches the offer,
 *   or its queued email sends a token a resend replaced;
 * - a resend leaves the claim's old token acceptable on the old release;
 * - the second pass turns a resent offer back into the expired claim it was copied from;
 * - retrying a claimed offer whose activation dead-lettered silently does nothing;
 * - a revoke leaves the claim acceptable on the old release, or overrides an accept it committed;
 * - an accept that committed after a pass copied the claim as expired is never recorded;
 * - the compatibility list hides an accepted claim still activating, or shows a dead-lettered
 *   activation as still running;
 * - the compatibility list shows an open claim whose email is still sending or stopped retrying
 *   as waiting on the owner;
 * - overlapping compatibility creates for one owner email issue two offers.
 */
import { db } from '@sim/db'
import {
  ENTERPRISE_OWNER_CLAIM_EVENT_TYPE,
  readOwnerClaims,
} from '@sim/db/legacy-owner-claim-offers'
import {
  issuedSubscriptionOffer,
  member,
  organization,
  outboxEvent,
  project,
  user,
  workspace,
} from '@sim/db/schema'
import { backfillIssuedSubscriptionOffers } from '@sim/db/script-migrations/0038_backfill_issued_subscription_offers'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { sha256Hex } from '@sim/security/hash'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { generateId } from '@sim/utils/id'
import { and, sql as drizzleSql, eq, gte, inArray } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/env-flags')>()),
  isBillingEnabled: true,
}))
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)

import { ENTERPRISE_PROVISION_EVENT_TYPE } from '@/lib/billing/enterprise-outbox-events'
import { ENTERPRISE_OWNER_ACTIVATION_EVENT_TYPE } from '@/lib/billing/enterprise-owner-claim-events'
import {
  acceptSubscriptionOffer,
  createLegacyOwnerClaim,
  getSubscriptionOfferDetails,
  legacyOwnerClaimOutboxHandlers,
  listLegacyOwnerClaims,
  resendSubscriptionOffer,
  retryLegacyOwnerClaim,
  revokeSubscriptionOffer,
} from '@/lib/billing/issued-subscriptions/offers'
import { SUBSCRIPTION_OFFER_EMAIL_EVENT_TYPE } from '@/lib/billing/issued-subscriptions/offers/events'
import EnterpriseOwnerClaimRedirect from '@/app/enterprise/claim/[id]/page'

const DAY_MS = 86_400_000
const testStartedAt = new Date()
const sql = postgres(readTestDatabaseUrl(), { max: 1, onnotice: () => undefined })
const userIds: string[] = []
const organizationIds: string[] = []
const claimIds: string[] = []

async function createUser() {
  const id = `backfill-${generateId()}`
  const email = `${id}@backfill.test`
  const now = new Date()
  await db.insert(user).values({
    id,
    name: 'Backfill Owner',
    email,
    emailVerified: false,
    createdAt: now,
    updatedAt: now,
  })
  userIds.push(id)
  return { id, email, name: 'Backfill Owner' }
}

async function createOrganization(ownerId: string) {
  const id = `backfill-org-${generateId()}`
  await db.insert(organization).values({ id, name: 'Accepted Co', slug: id })
  await db
    .insert(member)
    .values({ id: generateId(), userId: ownerId, organizationId: id, role: 'owner' })
  organizationIds.push(id)
  return id
}

/** An owner claim exactly as the previous release stored it. */
function claimPayload(ownerEmail: string, token: string, extra: Record<string, unknown> = {}) {
  return {
    version: 1,
    request: {
      requestKey: generateId(),
      ownerEmail,
      organizationName: 'Legacy Claim Co',
      requestedByEmail: 'ops@backfill.test',
      requestedByUserId: null,
      requestedByName: 'Ops',
      invoiceAmountCents: 250_000,
      billingInterval: 'year',
      invitations: [],
      usageLimitCredits: 100_000,
      seats: 4,
      concurrencyLimit: 30,
      pausePaymentCollection: false,
    },
    token,
    expiresAt: new Date(Date.now() + 5 * DAY_MS).toISOString(),
    ...extra,
  }
}

async function insertClaim(payload: unknown) {
  const id = generateId()
  await db.insert(outboxEvent).values({
    id,
    eventType: ENTERPRISE_OWNER_CLAIM_EVENT_TYPE,
    payload,
    status: 'completed',
  })
  claimIds.push(id)
  return id
}

async function readOffers(ids: string[]) {
  const rows = await db
    .select()
    .from(issuedSubscriptionOffer)
    .where(inArray(issuedSubscriptionOffer.id, ids))
  return new Map(rows.map((row) => [row.id, row]))
}

afterAll(async () => {
  if (claimIds.length > 0) {
    await db.delete(issuedSubscriptionOffer).where(inArray(issuedSubscriptionOffer.id, claimIds))
  }
  if (userIds.length > 0) {
    const owned = await db
      .select({ organizationId: member.organizationId })
      .from(member)
      .where(inArray(member.userId, userIds))
    organizationIds.push(...owned.map((row) => row.organizationId))
    await db.delete(workspace).where(inArray(workspace.ownerId, userIds))
    await db.delete(project).where(inArray(project.ownerId, userIds))
  }
  if (organizationIds.length > 0) {
    await db.delete(organization).where(inArray(organization.id, organizationIds))
  }
  await db.delete(outboxEvent).where(gte(outboxEvent.createdAt, testStartedAt))
  // Claims backdated before the run started fall outside the window above.
  if (claimIds.length > 0) await db.delete(outboxEvent).where(inArray(outboxEvent.id, claimIds))
  if (userIds.length > 0) await db.delete(user).where(inArray(user.id, userIds))
  await sql.end()
})

describe('backfilling owner claims into offers', () => {
  it('maps each claim state, then reruns without change and picks up a later revoke', async () => {
    const openOwner = await createUser()
    const acceptedOwner = await createUser()
    const acceptedOrganization = await createOrganization(acceptedOwner.id)
    const acceptedAt = new Date(Date.now() - DAY_MS).toISOString()
    const operationId = `op-${generateId()}`

    const open = await insertClaim(claimPayload(openOwner.email, 'open-token'))
    const expired = await insertClaim(
      claimPayload('expired@backfill.test', 'expired-token', {
        expiresAt: new Date(Date.now() - DAY_MS).toISOString(),
      })
    )
    const revoked = await insertClaim(
      claimPayload('revoked@backfill.test', 'revoked-token', {
        revokedAt: new Date(Date.now() - DAY_MS).toISOString(),
      })
    )
    const accepted = await insertClaim(
      claimPayload(acceptedOwner.email, 'accepted-token', {
        acceptance: {
          acceptedAt,
          ownerUserId: acceptedOwner.id,
          organizationId: acceptedOrganization,
          workspaceIds: [],
          reportingPeriodAnchorDate: acceptedAt.slice(0, 10),
          activationEventId: `activation-${generateId()}`,
          createdDefaultWorkspaceId: null,
        },
        provisioningOperationId: operationId,
      })
    )
    const laterRevoked = await insertClaim(claimPayload('later@backfill.test', 'later-token'))

    await backfillIssuedSubscriptionOffers(sql, { batchSize: 2 })
    const first = await readOffers([open, expired, revoked, accepted, laterRevoked])

    expect(first.get(open)).toMatchObject({
      status: 'open',
      kind: 'paid',
      plan: 'enterprise',
      recipientEmail: openOwner.email,
      seats: 4,
      invoiceAmountCents: 250_000,
      billingInterval: 'year',
      usageLimitCredits: 100_000,
      concurrencyLimit: 30,
      organizationName: 'Legacy Claim Co',
    })
    expect(first.get(expired)?.status).toBe('expired')
    expect(first.get(revoked)?.status).toBe('revoked')
    expect(first.get(accepted)).toMatchObject({
      status: 'claimed',
      organizationId: acceptedOrganization,
      claimantUserId: acceptedOwner.id,
      issueOperationId: operationId,
      claimedAt: new Date(acceptedAt),
    })

    await backfillIssuedSubscriptionOffers(sql)
    const second = await readOffers([open, expired, revoked, accepted, laterRevoked])
    for (const [id, row] of first) expect(second.get(id)?.updatedAt).toEqual(row.updatedAt)

    const [source] = await db.select().from(outboxEvent).where(eq(outboxEvent.id, laterRevoked))
    await db
      .update(outboxEvent)
      .set({
        payload: {
          ...(source?.payload as Record<string, unknown>),
          revokedAt: new Date().toISOString(),
        },
      })
      .where(eq(outboxEvent.id, laterRevoked))
    await backfillIssuedSubscriptionOffers(sql)
    const third = await readOffers([open, laterRevoked])

    expect(third.get(laterRevoked)?.status).toBe('revoked')
    expect(third.get(open)?.updatedAt).toEqual(first.get(open)?.updatedAt)
  })

  it('fails on an unreadable claim and names it', async () => {
    const broken = await insertClaim({ version: 1, request: { ownerEmail: 'x@backfill.test' } })
    try {
      await expect(backfillIssuedSubscriptionOffers(sql)).rejects.toThrow(broken)
    } finally {
      await db.delete(outboxEvent).where(eq(outboxEvent.id, broken))
    }
  })
})

describe('owner-claim links emailed before the backfill', () => {
  it('claim the backfilled offer through the redirect', async () => {
    const owner = await createUser()
    const token = `legacy-${generateId()}`
    const claimId = await insertClaim(claimPayload(owner.email, token))
    await backfillIssuedSubscriptionOffers(sql)

    let location = ''
    try {
      await EnterpriseOwnerClaimRedirect({
        params: Promise.resolve({ id: claimId }),
        searchParams: Promise.resolve({ token }),
      })
    } catch (error) {
      location = String((error as { digest?: string }).digest ?? '')
    }
    const target = new URL(
      location.split(';').find((part) => part.startsWith('/')) ?? '',
      'http://x'
    )
    expect(target.pathname).toBe(`/offers/claim/${claimId}`)

    const result = await acceptSubscriptionOffer({
      offerId: claimId,
      token: target.searchParams.get('token'),
      userId: owner.id,
      userEmail: owner.email,
      userName: owner.name,
      workspaceIds: [],
    })
    expect(result).toMatchObject({ success: true })
    const [offer] = await db
      .select()
      .from(issuedSubscriptionOffer)
      .where(eq(issuedSubscriptionOffer.id, claimId))
    const [operation] = await db
      .select()
      .from(outboxEvent)
      .where(eq(outboxEvent.id, offer?.issueOperationId ?? ''))
    expect(operation?.eventType).toBe(ENTERPRISE_PROVISION_EVENT_TYPE)
    expect((operation?.payload as { request: Record<string, unknown> }).request).toMatchObject({
      ownerUserId: owner.id,
      invoiceAmountCents: 250_000,
      seats: 4,
    })
  })
})

/** The legacy claim payload as the old release last wrote it, with a patch applied. */
async function patchClaim(claimId: string, patch: Record<string, unknown>) {
  const [row] = await db.select().from(outboxEvent).where(eq(outboxEvent.id, claimId))
  await db
    .update(outboxEvent)
    .set({ payload: { ...(row?.payload as Record<string, unknown>), ...patch } })
    .where(eq(outboxEvent.id, claimId))
}

async function readOffer(id: string) {
  const [row] = await db
    .select()
    .from(issuedSubscriptionOffer)
    .where(eq(issuedSubscriptionOffer.id, id))
  if (!row) throw new Error('offer row missing')
  return row
}

function acceptAs(
  owner: { id: string; email: string; name: string },
  offerId: string,
  token: string
) {
  return acceptSubscriptionOffer({
    offerId,
    token,
    userId: owner.id,
    userEmail: owner.email,
    userName: owner.name,
    workspaceIds: [],
  })
}

const ACTOR = { id: null, name: 'Backfill Test', email: null }

function legacyContext(eventId: string, eventType: string) {
  return {
    eventId,
    eventType,
    attempts: 0,
    maxAttempts: 10,
    signal: new AbortController().signal,
    checkpointPayload: async () => undefined,
  }
}

describe('the old release serving after the first pass', () => {
  it('refuses an offer whose claim the old release revoked', async () => {
    const owner = await createUser()
    const token = `revoked-late-${generateId()}`
    const claimId = await insertClaim(claimPayload(owner.email, token))
    await backfillIssuedSubscriptionOffers(sql)
    await patchClaim(claimId, { revokedAt: new Date().toISOString() })

    expect(await acceptAs(owner, claimId, token)).toMatchObject({ success: false, kind: 'revoked' })
    expect((await readOffer(claimId)).status).toBe('revoked')
    expect(await db.select().from(member).where(eq(member.userId, owner.id))).toEqual([])
  })

  it('refuses an offer whose claim the old release accepted', async () => {
    const owner = await createUser()
    const token = `accepted-late-${generateId()}`
    const claimId = await insertClaim(claimPayload(owner.email, token))
    await backfillIssuedSubscriptionOffers(sql)
    await patchClaim(claimId, {
      acceptance: {
        acceptedAt: new Date().toISOString(),
        ownerUserId: owner.id,
        organizationId: `org-${generateId()}`,
        workspaceIds: [],
        reportingPeriodAnchorDate: new Date().toISOString().slice(0, 10),
        activationEventId: `activation-${generateId()}`,
        createdDefaultWorkspaceId: null,
      },
    })

    expect(await acceptAs(owner, claimId, token)).toMatchObject({
      success: false,
      kind: 'already-claimed',
    })
    expect((await readOffer(claimId)).status).toBe('open')
  })

  it('points a claimed offer at the provisioning the old activation started', async () => {
    const owner = await createUser()
    const organizationId = await createOrganization(owner.id)
    const activationEventId = `activation-${generateId()}`
    const acceptedAt = new Date(Date.now() - DAY_MS).toISOString()
    const claimId = await insertClaim(
      claimPayload(owner.email, `pointer-${generateId()}`, {
        acceptance: {
          acceptedAt,
          ownerUserId: owner.id,
          organizationId,
          workspaceIds: [],
          reportingPeriodAnchorDate: acceptedAt.slice(0, 10),
          activationEventId,
          createdDefaultWorkspaceId: null,
        },
      })
    )
    await backfillIssuedSubscriptionOffers(sql)
    expect((await readOffer(claimId)).issueOperationId).toBe(activationEventId)

    const provisioningOperationId = `provision-${generateId()}`
    await patchClaim(claimId, { provisioningOperationId })
    await backfillIssuedSubscriptionOffers(sql)

    expect((await readOffer(claimId)).issueOperationId).toBe(provisioningOperationId)
  })

  it('keeps a resent offer open on the second pass', async () => {
    const owner = await createUser()
    const claimId = await insertClaim(
      claimPayload(owner.email, `resent-${generateId()}`, {
        expiresAt: new Date(Date.now() - DAY_MS).toISOString(),
      })
    )
    await backfillIssuedSubscriptionOffers(sql)
    expect((await readOffer(claimId)).status).toBe('expired')

    await resendSubscriptionOffer(claimId, ACTOR)
    await backfillIssuedSubscriptionOffers(sql)

    expect((await readOffer(claimId)).status).toBe('open')
  })

  it('does not send a queued claim email once a resend replaced its token', async () => {
    const owner = await createUser()
    const token = `queued-${generateId()}`
    const payload = claimPayload(owner.email, token)
    const claimId = await insertClaim(payload)
    await backfillIssuedSubscriptionOffers(sql)
    await resendSubscriptionOffer(claimId, ACTOR)
    emailMailerMockFns.mockSendEmail.mockReset()
    emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })

    await legacyOwnerClaimOutboxHandlers[ENTERPRISE_OWNER_CLAIM_EVENT_TYPE](
      payload,
      legacyContext(claimId, ENTERPRISE_OWNER_CLAIM_EVENT_TYPE)
    )

    expect(emailMailerMockFns.mockSendEmail).not.toHaveBeenCalled()
  })

  it('retires the claim token on resend so the old release refuses the old link', async () => {
    const owner = await createUser()
    const token = `resend-retire-${generateId()}`
    const claimId = await insertClaim(claimPayload(owner.email, token))
    await backfillIssuedSubscriptionOffers(sql)

    await resendSubscriptionOffer(claimId, ACTOR)

    const claim = await readClaimPayload(claimId)
    const retired = (claim?.payload as { token?: string }).token
    expect(retired).toEqual(expect.any(String))
    expect(retired).not.toBe(token)
    expect(sha256Hex(retired ?? '')).not.toBe((await readOffer(claimId)).tokenHash)
    await backfillIssuedSubscriptionOffers(sql)
    expect((await readOffer(claimId)).status).toBe('open')
  })

  it('retries a claimed offer whose activation dead-lettered', async () => {
    const owner = await createUser()
    const organizationId = await createOrganization(owner.id)
    const activationEventId = generateId()
    const acceptedAt = new Date().toISOString()
    const claimId = await insertClaim(
      claimPayload(owner.email, `dead-${generateId()}`, {
        acceptance: {
          acceptedAt,
          ownerUserId: owner.id,
          organizationId,
          workspaceIds: [],
          reportingPeriodAnchorDate: acceptedAt.slice(0, 10),
          activationEventId,
          createdDefaultWorkspaceId: null,
        },
      })
    )
    await db.insert(outboxEvent).values({
      id: activationEventId,
      eventType: ENTERPRISE_OWNER_ACTIVATION_EVENT_TYPE,
      payload: { claimId },
      status: 'dead_letter',
      attempts: 10,
      lastError: 'activation failed',
    })
    await backfillIssuedSubscriptionOffers(sql)

    await retryLegacyOwnerClaim(claimId, ACTOR)

    const [activation] = await db
      .select({ status: outboxEvent.status, attempts: outboxEvent.attempts })
      .from(outboxEvent)
      .where(eq(outboxEvent.id, activationEventId))
    expect(activation?.status).toBe('completed')
  })
})

function acceptance(owner: { id: string }, organizationId: string) {
  const acceptedAt = new Date().toISOString()
  return {
    acceptedAt,
    ownerUserId: owner.id,
    organizationId,
    workspaceIds: [],
    reportingPeriodAnchorDate: acceptedAt.slice(0, 10),
    activationEventId: `activation-${generateId()}`,
    createdDefaultWorkspaceId: null,
  }
}

describe('the catch-up pass after the old release drains', () => {
  it('revokes an expired copy the old release revoked afterwards', async () => {
    const claimId = await insertClaim(
      claimPayload('expired-revoked@backfill.test', `expired-${generateId()}`, {
        expiresAt: new Date(Date.now() - DAY_MS).toISOString(),
      })
    )
    await backfillIssuedSubscriptionOffers(sql)
    expect((await readOffer(claimId)).status).toBe('expired')

    const revokedAt = new Date().toISOString()
    await patchClaim(claimId, { revokedAt })
    await backfillIssuedSubscriptionOffers(sql)

    expect(await readOffer(claimId)).toMatchObject({
      status: 'revoked',
      revokedAt: new Date(revokedAt),
    })
  })

  it('records an accept the old release made after the offer was resent', async () => {
    const owner = await createUser()
    const organizationId = await createOrganization(owner.id)
    const claimId = await insertClaim(claimPayload(owner.email, `resent-${generateId()}`))
    await backfillIssuedSubscriptionOffers(sql)
    await resendSubscriptionOffer(claimId, ACTOR)
    const accepted = acceptance(owner, organizationId)
    await patchClaim(claimId, { acceptance: accepted })

    await backfillIssuedSubscriptionOffers(sql)

    expect(await readOffer(claimId)).toMatchObject({
      status: 'claimed',
      organizationId,
      claimantUserId: owner.id,
      issueOperationId: accepted.activationEventId,
    })
  })

  it('records a revoke the old release made after the offer was resent', async () => {
    const owner = await createUser()
    const claimId = await insertClaim(claimPayload(owner.email, `resent-${generateId()}`))
    await backfillIssuedSubscriptionOffers(sql)
    await resendSubscriptionOffer(claimId, ACTOR)
    await patchClaim(claimId, { revokedAt: new Date().toISOString() })

    await backfillIssuedSubscriptionOffers(sql)

    expect((await readOffer(claimId)).status).toBe('revoked')
  })

  it('refuses to resend an offer whose claim the old release accepted', async () => {
    const owner = await createUser()
    const organizationId = await createOrganization(owner.id)
    const claimId = await insertClaim(claimPayload(owner.email, `accepted-${generateId()}`))
    await backfillIssuedSubscriptionOffers(sql)
    const before = await readOffer(claimId)
    await patchClaim(claimId, { acceptance: acceptance(owner, organizationId) })

    await expect(resendSubscriptionOffer(claimId, ACTOR)).rejects.toThrow(/previous release/)
    expect((await readOffer(claimId)).tokenHash).toBe(before.tokenHash)
  })

  it('records an accept that committed after the pass copied the claim as expired', async () => {
    const owner = await createUser()
    const organizationId = await createOrganization(owner.id)
    const claimId = await insertClaim(
      claimPayload(owner.email, `late-accept-${generateId()}`, {
        expiresAt: new Date(Date.now() - DAY_MS).toISOString(),
      })
    )
    await backfillIssuedSubscriptionOffers(sql)
    expect((await readOffer(claimId)).status).toBe('expired')

    const accepted = acceptance(owner, organizationId)
    await patchClaim(claimId, { acceptance: accepted })
    await backfillIssuedSubscriptionOffers(sql)

    expect(await readOffer(claimId)).toMatchObject({
      status: 'claimed',
      organizationId,
      claimantUserId: owner.id,
      issueOperationId: accepted.activationEventId,
    })
  })

  it('pages through claims that share one creation time', async () => {
    const createdAt = new Date(Date.now() - 3 * DAY_MS)
    const ids: string[] = []
    for (let index = 0; index < 5; index++) {
      const id = generateId()
      await db.insert(outboxEvent).values({
        id,
        eventType: ENTERPRISE_OWNER_CLAIM_EVENT_TYPE,
        payload: claimPayload(`tied-${index}@backfill.test`, `tied-${generateId()}`),
        status: 'completed',
        createdAt,
      })
      claimIds.push(id)
      ids.push(id)
    }

    await backfillIssuedSubscriptionOffers(sql, { batchSize: 2 })

    expect((await readOffers(ids)).size).toBe(5)
  })
})

async function readClaimPayload(claimId: string) {
  const [row] = await db
    .select({ payload: outboxEvent.payload, status: outboxEvent.status })
    .from(outboxEvent)
    .where(eq(outboxEvent.id, claimId))
  return row
}

describe('revoking a copied claim while the old release serves', () => {
  it('records the revoke on the claim so the old release refuses its link', async () => {
    const owner = await createUser()
    const claimId = await insertClaim(claimPayload(owner.email, `revoke-${generateId()}`))
    await backfillIssuedSubscriptionOffers(sql)

    await revokeSubscriptionOffer(claimId, ACTOR)

    expect((await readOffer(claimId)).status).toBe('revoked')
    const claim = await readClaimPayload(claimId)
    expect((claim?.payload as { revokedAt?: string }).revokedAt).toEqual(expect.any(String))
    expect(claim?.status).toBe('completed')
  })

  it('refuses when the old release already accepted the claim', async () => {
    const owner = await createUser()
    const organizationId = await createOrganization(owner.id)
    const claimId = await insertClaim(claimPayload(owner.email, `revoke-late-${generateId()}`))
    await backfillIssuedSubscriptionOffers(sql)
    await patchClaim(claimId, { acceptance: acceptance(owner, organizationId) })

    await expect(revokeSubscriptionOffer(claimId, ACTOR)).rejects.toThrow(/already accepted/)
    expect((await readOffer(claimId)).status).toBe('open')
    const claim = await readClaimPayload(claimId)
    expect((claim?.payload as { revokedAt?: string }).revokedAt).toBeUndefined()
  })
})

describe('the owner-claim compatibility routes', () => {
  it('list an accepted claim still activating, and show a dead-lettered activation as failed', async () => {
    const owner = await createUser()
    const organizationId = await createOrganization(owner.id)
    const accepted = acceptance(owner, organizationId)
    const claimId = await insertClaim(
      claimPayload(owner.email, `listed-${generateId()}`, { acceptance: accepted })
    )
    await db.insert(outboxEvent).values({
      id: accepted.activationEventId,
      eventType: ENTERPRISE_OWNER_ACTIVATION_EVENT_TYPE,
      payload: { claimId },
      status: 'dead_letter',
      attempts: 10,
      lastError: 'activation failed',
    })
    await backfillIssuedSubscriptionOffers(sql)

    const { data } = await listLegacyOwnerClaims({ limit: 500, offset: 0 })

    expect(data.find((claim) => claim.id === claimId)).toMatchObject({
      stage: 'activation',
      status: 'failed',
      error: 'activation failed',
    })
  })

  it('show an open claim as sending, failed or awaiting its owner by its current email', async () => {
    const created = await createLegacyOwnerClaim(
      {
        ownerEmail: `email-state-${generateId()}@backfill.test`,
        organizationName: 'Email State Co',
        invoiceAmountUsd: 1_000,
        billingInterval: 'year',
        invitations: [],
        seats: 3,
      },
      ACTOR
    )
    claimIds.push(created.id)
    const setEmail = (status: 'dead_letter' | 'completed', lastError: string | null) =>
      db
        .update(outboxEvent)
        .set({ status, lastError })
        .where(
          and(
            eq(outboxEvent.eventType, SUBSCRIPTION_OFFER_EMAIL_EVENT_TYPE),
            drizzleSql`${outboxEvent.payload}->>'offerId' = ${created.id}`
          )
        )
    const listed = async () =>
      (await listLegacyOwnerClaims({ limit: 500, offset: 0 })).data.find(
        (claim) => claim.id === created.id
      )

    expect(created).toMatchObject({ stage: 'owner_email', status: 'sending' })
    await setEmail('dead_letter', 'mailer down')
    expect(await listed()).toMatchObject({
      stage: 'owner_email',
      status: 'failed',
      error: 'mailer down',
    })
    await setEmail('completed', null)
    expect(await listed()).toMatchObject({ stage: 'owner_acceptance', status: 'awaiting_owner' })
  })

  it('show a copied claim whose own email stopped retrying as failed until a resend', async () => {
    const owner = await createUser()
    const claimId = await insertClaim(claimPayload(owner.email, `email-dead-${generateId()}`))
    await db
      .update(outboxEvent)
      .set({ status: 'dead_letter', lastError: 'legacy mailer down' })
      .where(eq(outboxEvent.id, claimId))
    await backfillIssuedSubscriptionOffers(sql)
    const listed = async () =>
      (await listLegacyOwnerClaims({ limit: 500, offset: 0 })).data.find(
        (claim) => claim.id === claimId
      )

    expect(await listed()).toMatchObject({ status: 'failed', error: 'legacy mailer down' })
    await resendSubscriptionOffer(claimId, ACTOR)
    expect(await listed()).toMatchObject({ stage: 'owner_email', status: 'sending', error: null })
  })

  it('issue one offer when overlapping creates name the same owner', async () => {
    const input = (ownerEmail: string, seats: number) => ({
      ownerEmail,
      organizationName: 'Overlap Co',
      invoiceAmountUsd: 1_000,
      billingInterval: 'year' as const,
      invitations: [],
      seats,
    })
    const sameEmail = `overlap-same-${generateId()}@backfill.test`
    const differentEmail = `overlap-different-${generateId()}@backfill.test`

    const same = await Promise.all([
      createLegacyOwnerClaim(input(sameEmail, 3), ACTOR),
      createLegacyOwnerClaim(input(sameEmail, 3), ACTOR),
    ])
    const different = await Promise.allSettled([
      createLegacyOwnerClaim(input(differentEmail, 5), ACTOR),
      createLegacyOwnerClaim(input(differentEmail, 6), ACTOR),
    ])
    const offers = await db
      .select({ id: issuedSubscriptionOffer.id, email: issuedSubscriptionOffer.recipientEmail })
      .from(issuedSubscriptionOffer)
      .where(inArray(issuedSubscriptionOffer.recipientEmail, [sameEmail, differentEmail]))
    claimIds.push(...offers.map((offer) => offer.id))

    expect(same[0].id).toBe(same[1].id)
    expect(offers.filter((offer) => offer.email === sameEmail)).toHaveLength(1)
    expect(offers.filter((offer) => offer.email === differentEmail)).toHaveLength(1)
    expect(different.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  })
})

describe('a claim the old release created after the first pass', () => {
  it('opens through its emailed link before the catch-up pass', async () => {
    const owner = await createUser()
    const token = `late-${generateId()}`
    const claimId = await insertClaim(claimPayload(owner.email, token))

    const details = await getSubscriptionOfferDetails({
      offerId: claimId,
      token,
      userId: owner.id,
      userEmail: owner.email,
    })

    expect(details).not.toBeNull()
    expect((await readOffer(claimId)).status).toBe('open')
  })

  it('can be accepted before the catch-up pass', async () => {
    const owner = await createUser()
    const token = `late-accept-${generateId()}`
    const claimId = await insertClaim(claimPayload(owner.email, token))

    expect(await acceptAs(owner, claimId, token)).toMatchObject({ success: true })
    expect((await readOffer(claimId)).status).toBe('claimed')
  })

  it('gets its offer row when its queued email is sent', async () => {
    const owner = await createUser()
    const payload = claimPayload(owner.email, `late-email-${generateId()}`)
    const claimId = await insertClaim(payload)
    emailMailerMockFns.mockSendEmail.mockReset()
    emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })

    await legacyOwnerClaimOutboxHandlers[ENTERPRISE_OWNER_CLAIM_EVENT_TYPE](
      payload,
      legacyContext(claimId, ENTERPRISE_OWNER_CLAIM_EVENT_TYPE)
    )

    expect((await readOffer(claimId)).status).toBe('open')
    expect(emailMailerMockFns.mockSendEmail).toHaveBeenCalledTimes(1)
  })
})

interface PlanNode {
  'Node Type': string
  'Index Name'?: string
  'Presorted Key'?: string[]
  Plans?: PlanNode[]
}

function planNodes(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(planNodes)]
}

describe('running the backfill in production', () => {
  it('reads each page in index order without sorting the remaining claims', async () => {
    const cursor = { createdAt: '2026-01-01 00:00:00', id: 'cursor' }
    const nodes = await sql.begin(async (tx) => {
      await tx`SELECT set_config('enable_seqscan', 'off', true)`
      const { string } = await readOwnerClaims(tx, cursor, 100).describe()
      const [row] = await tx.unsafe(`EXPLAIN (FORMAT JSON) ${string}`, [
        ENTERPRISE_OWNER_CLAIM_EVENT_TYPE,
        cursor.createdAt,
        cursor.createdAt,
        cursor.id,
        100,
      ])
      return planNodes((row['QUERY PLAN'] as [{ Plan: PlanNode }])[0].Plan)
    })

    // The index supplies created_at order; an incremental sort may only order ties by id within
    // that order, and stops at the page limit. Any other sort reads every remaining claim.
    const sorts = nodes.filter((node) => node['Node Type'].endsWith('Sort'))
    expect(
      sorts.filter(
        (node) =>
          node['Node Type'] !== 'Incremental Sort' ||
          node['Presorted Key']?.join(',') !== 'created_at'
      )
    ).toEqual([])
    expect(nodes.some((node) => node['Index Name'] === 'outbox_event_type_created_idx')).toBe(true)
  })

  it('gives up on a locked outbox instead of waiting for it', { timeout: 15_000 }, async () => {
    const blocker = postgres(readTestDatabaseUrl(), { max: 1, onnotice: () => undefined })
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let locked: () => void = () => undefined
    const lockTaken = new Promise<void>((resolve) => {
      locked = resolve
    })
    const holder = blocker
      .begin(async (tx) => {
        await tx`LOCK TABLE outbox_event IN ACCESS EXCLUSIVE MODE`
        locked()
        await held
      })
      .catch(() => undefined)
    try {
      await lockTaken
      await expect(
        backfillIssuedSubscriptionOffers(sql, { lockTimeoutMs: 200, statementTimeoutMs: 2_000 })
      ).rejects.toThrow(/lock timeout/)
    } finally {
      release()
      await holder
      await blocker.end()
    }
  })

  it('names the batch, constraint and claim when the table refuses a row', async () => {
    const claimId = await insertClaim(
      claimPayload('too-many-seats@backfill.test', `seats-${generateId()}`, {
        request: {
          ...claimPayload('too-many-seats@backfill.test', 'x').request,
          seats: 200_000,
        },
      })
    )
    try {
      const failure = await backfillIssuedSubscriptionOffers(sql, { batchSize: 1 }).catch(
        (error: unknown) => error
      )
      expect(String(failure)).toContain(claimId)
      expect(String(failure)).toContain('issued_subscription_offer_seats_check')
    } finally {
      await db.delete(outboxEvent).where(eq(outboxEvent.id, claimId))
    }
  })
})
