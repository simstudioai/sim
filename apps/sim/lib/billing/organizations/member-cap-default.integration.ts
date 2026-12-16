/**
 * The organization's default member credit cap against real PostgreSQL and Redis: who it applies
 * to, what outranks it, and that admission headroom follows it.
 */
import { db } from '@sim/db'
import { member, organization, organizationMemberUsageLimit, usageLog, user } from '@sim/db/schema'
import { readTestRedisUrl } from '@sim/db/testing/test-infrastructure'
import { envFlagsMock, resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { redisConfigMock, redisConfigMockFns } from '@sim/testing/mocks/redis-config.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import Redis from 'ioredis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type UpdateOrganizationMemberUsageLimitInput,
  updateOrganizationMemberUsageLimit,
} from '@/lib/billing/application/member-usage-limits/use-cases'
import { checkOrganizationMemberUsageLimit } from '@/lib/billing/calculations/usage-monitor'
import {
  releaseExecutionSlot,
  reserveExecutionSlot,
} from '@/lib/billing/calculations/usage-reservation'

vi.mock('@/lib/core/config/env-flags', () => envFlagsMock)
vi.mock('@/lib/core/config/redis', () => redisConfigMock)
vi.mock('@sim/audit', async (original) => ({
  ...(await original<typeof import('@sim/audit')>()),
  recordAudit: vi.fn(),
}))

const period = {
  start: new Date('2026-06-01T00:00:00.000Z'),
  end: new Date('2026-07-01T00:00:00.000Z'),
}

function newFixture() {
  return {
    orgId: generateId(),
    ownerId: generateId(),
    memberId: generateId(),
  }
}

let f = newFixture()
let redis: Redis
const reservations: string[] = []

async function seed(defaultLimitDollars: string | null) {
  const now = new Date()
  await db.insert(user).values(
    [f.ownerId, f.memberId].map((id) => ({
      id,
      name: `Fixture ${id}`,
      email: `${id}@default-cap.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values({
    id: f.orgId,
    name: 'Default cap fixture',
    slug: `default-cap-${f.orgId}`,
    defaultMemberUsageLimit: defaultLimitDollars,
    createdAt: now,
  })
  await db.insert(member).values([
    { id: generateId(), userId: f.ownerId, organizationId: f.orgId, role: 'owner' },
    { id: generateId(), userId: f.memberId, organizationId: f.orgId, role: 'member' },
  ])
}

async function spend(userId: string, dollars: string) {
  await db.insert(usageLog).values({
    id: generateId(),
    userId,
    category: 'model',
    source: 'workflow',
    description: 'default cap test',
    cost: dollars,
    billingEntityType: 'organization',
    billingEntityId: f.orgId,
    billingPeriodStart: period.start,
    billingPeriodEnd: period.end,
    createdAt: new Date(period.start.getTime() + 60_000),
  })
}

function check(userId: string) {
  return checkOrganizationMemberUsageLimit(userId, f.orgId, period)
}

function setOwnLimit(userId: string, creditLimit: number | 'unlimited' | null) {
  /** The use case's `execute` is typed by its operation's input, which omits the cap itself. */
  const input: UpdateOrganizationMemberUsageLimitInput = {
    organizationId: f.orgId,
    userId,
    creditLimit,
  }
  return updateOrganizationMemberUsageLimit.execute({
    principal: { kind: 'session', userId: f.ownerId, sessionId: `session-${f.ownerId}` },
    input,
  })
}

beforeAll(async () => {
  redis = new Redis(readTestRedisUrl(), { lazyConnect: true, maxRetriesPerRequest: 0 })
  await redis.connect()
})

beforeEach(() => {
  setEnvFlags({ isHosted: true, isBillingEnabled: true })
  redisConfigMockFns.mockGetRedisClient.mockReturnValue(redis)
  f = newFixture()
})

afterEach(async () => {
  await Promise.all(reservations.splice(0).map(releaseExecutionSlot))
  await db.delete(usageLog).where(eq(usageLog.billingEntityId, f.orgId))
  await db
    .delete(organizationMemberUsageLimit)
    .where(eq(organizationMemberUsageLimit.organizationId, f.orgId))
  await db.delete(member).where(eq(member.organizationId, f.orgId))
  await db.delete(organization).where(eq(organization.id, f.orgId))
  await db.delete(user).where(inArray(user.id, [f.ownerId, f.memberId]))
})

afterAll(async () => {
  resetEnvFlagsMock()
  await redis?.quit()
  await db.$client.end()
})

describe('default member credit cap on PostgreSQL', () => {
  it('refuses a member without their own cap, owners included, at the default', async () => {
    await seed('1')
    await spend(f.memberId, '1')
    await spend(f.ownerId, '1')

    expect(await check(f.memberId)).toMatchObject({ isExceeded: true, currentUsage: 1, limit: 1 })
    expect(await check(f.ownerId)).toMatchObject({ isExceeded: true, limit: 1 })
  })

  it('lets a member’s own cap outrank the default', async () => {
    await seed('1')
    await spend(f.memberId, '1')
    await setOwnLimit(f.memberId, 1000)

    expect(await check(f.memberId)).toMatchObject({ isExceeded: false, limit: 5 })
  })

  it('returns a member to the default when their own cap is cleared', async () => {
    await seed('1')
    await spend(f.memberId, '1')
    await setOwnLimit(f.memberId, 1000)
    await setOwnLimit(f.memberId, null)

    expect(await check(f.memberId)).toMatchObject({ isExceeded: true, limit: 1 })
  })

  it('leaves a member with the explicit no-cap override uncapped despite the default', async () => {
    await seed('1')
    await spend(f.memberId, '1')
    await setOwnLimit(f.memberId, 'unlimited')

    expect(await check(f.memberId)).toEqual({ isExceeded: false, currentUsage: 0, limit: null })
    const [row] = await db
      .select({ usageLimit: organizationMemberUsageLimit.usageLimit })
      .from(organizationMemberUsageLimit)
      .where(eq(organizationMemberUsageLimit.userId, f.memberId))
    expect(row).toEqual({ usageLimit: null })
  })

  it('admits only as many parallel runs as the default leaves headroom for', async () => {
    await seed('0.02')
    await spend(f.memberId, '0.01')
    const memberUsage = await check(f.memberId)
    expect(memberUsage).toMatchObject({ isExceeded: false, currentUsage: 0.01, limit: 0.02 })
    if (memberUsage.limit === null) throw new Error('Expected the default to cap the member')
    const memberLimit = memberUsage.limit

    const results = await Promise.all(
      Array.from({ length: 10 }, () => {
        const reservationId = generateId()
        reservations.push(reservationId)
        return reserveExecutionSlot({
          billingEntity: { type: 'organization', id: f.orgId },
          reservationId,
          plan: 'enterprise',
          currentUsage: 0,
          limit: 100,
          member: {
            organizationId: f.orgId,
            actorUserId: f.memberId,
            currentUsage: memberUsage.currentUsage,
            limit: memberLimit,
          },
        })
      })
    )

    expect(results.filter((result) => result.reserved)).toHaveLength(2)
    expect(results.filter((result) => !result.reserved)).toEqual(
      Array.from({ length: 8 }, () => ({ reserved: false, reason: 'member_headroom' }))
    )
  })
})
