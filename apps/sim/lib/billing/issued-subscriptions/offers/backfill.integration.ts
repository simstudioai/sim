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
 * - an owner-claim link emailed before the backfill no longer claims the offer after the redirect.
 */
import { db } from '@sim/db'
import {
  issuedSubscriptionOffer,
  member,
  organization,
  outboxEvent,
  project,
  user,
  workspace,
} from '@sim/db/schema'
import {
  backfillIssuedSubscriptionOffers,
  ENTERPRISE_OWNER_CLAIM_EVENT_TYPE,
} from '@sim/db/script-migrations/0038_backfill_issued_subscription_offers'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { generateId } from '@sim/utils/id'
import { eq, gte, inArray } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/env-flags')>()),
  isBillingEnabled: true,
}))

import { ENTERPRISE_PROVISION_EVENT_TYPE } from '@/lib/billing/enterprise-outbox-events'
import { acceptSubscriptionOffer } from '@/lib/billing/issued-subscriptions/offers'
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
