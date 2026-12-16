/**
 * An owner hands their Team organization to another member and leaves it, against real
 * PostgreSQL. Failure mode: the previous owner's departure frees a seat that stays billed, because
 * transfer-and-leave skipped the seat reconciliation that removing a member runs.
 */
import { auditMock } from '@sim/testing/mocks/audit.mock'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isBillingEnabled: true }))
vi.mock('@/lib/posthog/server', () => ({ captureServerEvent: vi.fn() }))

async function loadRuntime() {
  const [{ db }, schema, { eq, inArray }, { transferOrganizationOwner }] = await Promise.all([
    import('@sim/db'),
    import('@sim/db/schema'),
    import('drizzle-orm'),
    import('@/lib/organizations/application/members'),
  ])
  return { db, schema, eq, inArray, transferOrganizationOwner }
}

describe('Transferring ownership and leaving in PostgreSQL', () => {
  let runtime: Awaited<ReturnType<typeof loadRuntime>>
  const organizationId = generateId()
  const subscriptionId = generateId()
  const ownerId = generateId()
  const newOwnerId = generateId()
  const memberId = generateId()
  const userIds = [ownerId, newOwnerId, memberId]

  beforeAll(async () => {
    runtime = await loadRuntime()
    const { db, schema } = runtime
    const now = new Date()
    await db.insert(schema.user).values(
      userIds.map((id) => ({
        id,
        name: 'Transfer fixture',
        email: `${id}@transfer-ownership.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db
      .insert(schema.organization)
      .values({ id: organizationId, name: 'Team', slug: organizationId, createdAt: now })
    await db.insert(schema.member).values([
      { id: generateId(), organizationId, userId: ownerId, role: 'owner' },
      { id: generateId(), organizationId, userId: newOwnerId, role: 'admin' },
      { id: generateId(), organizationId, userId: memberId, role: 'member' },
    ])
    await db.insert(schema.subscription).values({
      id: subscriptionId,
      plan: 'team',
      referenceId: organizationId,
      status: 'active',
      seats: 3,
      stripeSubscriptionId: `sub_${subscriptionId}`,
      periodStart: now,
      periodEnd: new Date(now.getTime() + 86_400_000),
    })
  }, 30_000)

  afterAll(async () => {
    const { db, schema, eq, inArray } = runtime
    const organizations = await db
      .select({ id: schema.member.organizationId })
      .from(schema.member)
      .where(inArray(schema.member.userId, userIds))
    const organizationIds = [organizationId, ...organizations.map((row) => row.id)]
    await db.delete(schema.subscription).where(eq(schema.subscription.id, subscriptionId))
    await db.delete(schema.organization).where(inArray(schema.organization.id, organizationIds))
    await db.delete(schema.user).where(inArray(schema.user.id, userIds))
  })

  it('hands over the organization, leaves it, and stops billing the freed seat', async () => {
    const { db, schema, eq } = runtime

    const result = await runtime.transferOrganizationOwner.execute({
      principal: { kind: 'session', userId: ownerId, sessionId: generateId() },
      input: { organizationId, newOwnerUserId: newOwnerId, alsoLeave: true },
    })

    expect(result.left).toBe(true)
    const members = await db
      .select({ userId: schema.member.userId, role: schema.member.role })
      .from(schema.member)
      .where(eq(schema.member.organizationId, organizationId))
    expect(new Map(members.map((row) => [row.userId, row.role]))).toEqual(
      new Map([
        [newOwnerId, 'owner'],
        [memberId, 'member'],
      ])
    )
    const [subscription] = await db
      .select({ seats: schema.subscription.seats })
      .from(schema.subscription)
      .where(eq(schema.subscription.id, subscriptionId))
    expect(subscription?.seats).toBe(2)
  })
})
