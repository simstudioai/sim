/**
 * Opening Stripe's billing portal through its route, against real PostgreSQL and Redis, with only
 * the session and Stripe replaced. The sponsorship refusals live in
 * `lib/billing/sponsorships/lifecycle.integration.ts`.
 *
 * Failure modes covered:
 * - the portal sends the payer back to another site;
 * - a page on one of the deployment's alias domains can no longer open the portal;
 * - an organization's portal opens for someone who does not administer it, or on the caller's own
 *   Stripe customer.
 */
import { db } from '@sim/db'
import { member, organization, subscription, user } from '@sim/db/schema'
import { createRouteContext } from '@sim/testing/helpers/http'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { createPortalSession } = vi.hoisted(() => {
  process.env.BILLING_ENABLED = 'true'
  process.env.TRUSTED_ORIGINS = 'https://alias.sim.test'
  // Without a scheme this parses with the opaque origin `null`, as a `javascript:` URL does.
  process.env.NEXT_PUBLIC_SOCKET_URL = 'localhost:3002'
  return { createPortalSession: vi.fn() }
})

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/billing/stripe-client', () => ({
  requireStripeClient: () => ({ billingPortal: { sessions: { create: createPortalSession } } }),
  getStripeClient: () => null,
}))

import { getBaseUrl } from '@/lib/core/utils/urls'
import { POST } from '@/app/api/billing/portal/route'

const suite = `billing-portal-${generateId()}`
const organizationId = `${suite}-org`
const organizationCustomer = `cus_${suite}_org`
const people = {
  owner: `${suite}-owner`,
  admin: `${suite}-admin`,
  member: `${suite}-member`,
  outsider: `${suite}-outsider`,
}

function open(userId: string, body: Record<string, unknown>) {
  authMockFns.mockGetSession.mockResolvedValue({
    user: { id: userId },
    session: { id: `session-${userId}` },
  })
  return POST(
    new NextRequest(`${getBaseUrl()}/api/billing/portal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    createRouteContext({})
  )
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    Object.values(people).map((id) => ({
      id,
      name: 'Billing Portal',
      email: `${id}@billing-portal.test`,
      emailVerified: true,
      stripeCustomerId: `cus_${id}`,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Billing Portal', slug: organizationId, createdAt: now })
  await db.insert(member).values(
    (['owner', 'admin', 'member'] as const).map((role) => ({
      id: generateId(),
      userId: people[role],
      organizationId,
      role,
      createdAt: now,
    }))
  )
  await db.insert(subscription).values({
    id: generateId(),
    plan: 'team_6000',
    referenceId: organizationId,
    stripeCustomerId: organizationCustomer,
    stripeSubscriptionId: `sub_${suite}`,
    status: 'active',
    seats: 3,
  })
})

beforeEach(() => {
  createPortalSession.mockReset()
  createPortalSession.mockResolvedValue({ url: 'https://billing.stripe.test/session' })
})

afterAll(async () => {
  await db.delete(subscription).where(eq(subscription.referenceId, organizationId))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, Object.values(people)))
})

describe('POST /api/billing/portal', () => {
  it.each([
    'https://attacker.example/billing',
    'http://localhost:3000@attacker.example/billing',
    'blob:http://localhost:3000/3f0c',
    'javascript:alert(1)',
    'not a url',
  ])('refuses to return the payer to %s', async (returnUrl) => {
    const response = await open(people.owner, { context: 'user', returnUrl })
    expect(response.status).toBe(400)
    expect(createPortalSession).not.toHaveBeenCalled()
  })

  it.each(['http://localhost:3000/settings/billing?tab=plan', 'https://alias.sim.test/billing'])(
    'returns the payer to %s, a page the app serves',
    async (returnUrl) => {
      const response = await open(people.owner, { context: 'user', returnUrl })
      expect(response.status).toBe(200)
      expect(createPortalSession).toHaveBeenCalledWith({
        customer: `cus_${people.owner}`,
        return_url: returnUrl,
      })
    }
  )

  it.each(['owner', 'admin'] as const)(
    "opens the organization's own customer for its %s",
    async (role) => {
      const response = await open(people[role], { context: 'organization', organizationId })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ url: 'https://billing.stripe.test/session' })
      expect(createPortalSession).toHaveBeenCalledWith(
        expect.objectContaining({ customer: organizationCustomer })
      )
    }
  )

  it.each(['member', 'outsider'] as const)(
    "refuses the organization's portal to a %s",
    async (role) => {
      const response = await open(people[role], { context: 'organization', organizationId })
      expect(response.status).toBe(403)
      expect(createPortalSession).not.toHaveBeenCalled()
    }
  )
})
