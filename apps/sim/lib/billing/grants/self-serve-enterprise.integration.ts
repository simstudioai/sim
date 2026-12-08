/**
 * Email credit grants on a self-serve Enterprise contract, against real PostgreSQL and the real
 * Enterprise subscription reconcile, with an in-memory Stripe.
 *
 * Failure modes covered:
 * - a contract reconcile after the claimed grant was partly spent shrinks the usage limit the
 *   claim raised, because the customer's chosen limit never took the award;
 * - a reconcile after an admin removes grant funds keeps the limit those funds raised;
 * - removing grant funds from a contract the customer set to unlimited turns it into a cap.
 */
import type { AdminPrincipal, SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  auditLog,
  emailCreditGrant,
  member,
  organization,
  subscription,
  usageCreditEntry,
  user,
} from '@sim/db/schema'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import {
  createInMemoryStripe,
  createMockStripeEvent,
  type InMemoryStripe,
  stripeClientMock,
} from '@sim/testing/mocks/stripe.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ON_DEMAND_UNLIMITED } from '@/lib/billing/constants'
import { updateOrganizationUsageLimit } from '@/lib/billing/core/organization'
import { debitOrganizationCredits } from '@/lib/billing/credits/attribution'
import {
  claimCreditGrant,
  issueCreditGrant,
  removeCreditGrant,
} from '@/lib/billing/grants/application/use-cases'
import { handleManualEnterpriseSubscription } from '@/lib/billing/webhooks/enterprise'

vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isHosted: true,
  isBillingEnabled: true,
}))
vi.mock('@/lib/billing/stripe-client', () => stripeClientMock)

const INVOICE_AMOUNT_CENTS = 1_000_000
const admin: AdminPrincipal = {
  kind: 'admin',
  credential: { kind: 'environment', humanEmail: 'operator@sim.test' },
  access: 'write',
}
const orgIds: string[] = []
const userIds: string[] = []
const grantIds: string[] = []
let stripe: InMemoryStripe

beforeEach(() => {
  stripe = createInMemoryStripe()
  stripeClientMock.requireStripeClient.mockReturnValue(stripe.client)
})

afterAll(async () => {
  if (grantIds.length) {
    await db.delete(auditLog).where(inArray(auditLog.resourceId, grantIds))
    await db.delete(usageCreditEntry).where(inArray(usageCreditEntry.grantId, grantIds))
    await db.delete(emailCreditGrant).where(inArray(emailCreditGrant.id, grantIds))
  }
  if (orgIds.length) {
    await db.delete(subscription).where(inArray(subscription.referenceId, orgIds))
    await db.delete(member).where(inArray(member.organizationId, orgIds))
    await db.delete(organization).where(inArray(organization.id, orgIds))
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds))
})

/** A self-serve Enterprise organization whose contract has been reconciled once from Stripe. */
async function selfServeContract() {
  const orgId = generateId()
  const userId = generateId()
  const email = `${userId}@grant.test`
  const stripeSubscriptionId = `sub_${generateId()}`
  orgIds.push(orgId)
  userIds.push(userId)
  await db.insert(user).values({
    id: userId,
    name: 'Grant owner',
    email,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(organization).values({ id: orgId, name: 'Self-serve org', slug: orgId })
  await db.insert(member).values({
    id: generateId(),
    userId,
    organizationId: orgId,
    role: 'owner',
    createdAt: new Date(),
  })
  stripe.addSubscription({
    id: stripeSubscriptionId,
    customer: `cus_${generateId()}`,
    unitAmount: INVOICE_AMOUNT_CENTS,
    metadata: {
      plan: 'enterprise',
      referenceId: orgId,
      seats: '2',
      invoiceAmountCents: String(INVOICE_AMOUNT_CENTS),
      usageLimitCredits: '1000000',
      selfServe: 'true',
      seatPriceCents: '5000',
    },
  })
  const reconcile = () =>
    handleManualEnterpriseSubscription(
      createMockStripeEvent('customer.subscription.updated', { id: stripeSubscriptionId })
    )
  await reconcile()
  const principal: SessionPrincipal = { kind: 'session', userId, sessionId: generateId() }
  const { grant } = await issueCreditGrant.execute({
    principal: admin,
    input: {
      issuanceKey: generateId(),
      recipientEmail: email,
      amountCents: 50_000,
      reason: 'Hackathon',
    },
  })
  grantIds.push(grant.id)
  const claimed = await claimCreditGrant.execute({
    principal,
    input: { grantId: grant.id, organizationId: orgId },
  })
  return { orgId, grant: claimed.grant, reconcile }
}

async function usageLimit(orgId: string) {
  const [org] = await db
    .select({ limit: organization.orgUsageLimit })
    .from(organization)
    .where(eq(organization.id, orgId))
  return Number(org.limit)
}

describe('grants on a self-serve Enterprise contract', () => {
  it('keeps the claimed limit through a reconcile after the grant is partly spent', async () => {
    const { orgId, reconcile } = await selfServeContract()
    const claimedLimit = await usageLimit(orgId)
    await db.transaction((tx) => debitOrganizationCredits(tx, orgId, '100', 'threshold'))
    await reconcile()
    expect(await usageLimit(orgId)).toBe(claimedLimit)
  })

  it('gives removed grant funds back across a reconcile', async () => {
    const { orgId, grant, reconcile } = await selfServeContract()
    const claimedLimit = await usageLimit(orgId)
    await removeCreditGrant.execute({
      principal: admin,
      input: {
        grantId: grant.id,
        operationId: generateId(),
        expectedRevision: grant.revision,
        action: 'remove_balance',
        amountCents: 20_000,
        reason: 'Correction',
      },
    })
    await reconcile()
    expect(await usageLimit(orgId)).toBe(claimedLimit - 200)
  })

  it('keeps an unlimited limit unlimited across a removal and a reconcile', async () => {
    const { orgId, grant, reconcile } = await selfServeContract()
    expect(await updateOrganizationUsageLimit(orgId, ON_DEMAND_UNLIMITED)).toEqual({
      success: true,
    })
    await removeCreditGrant.execute({
      principal: admin,
      input: {
        grantId: grant.id,
        operationId: generateId(),
        expectedRevision: grant.revision,
        action: 'remove_balance',
        amountCents: 20_000,
        reason: 'Correction',
      },
    })
    await reconcile()
    expect(await usageLimit(orgId)).toBe(ON_DEMAND_UNLIMITED)
  })
})
