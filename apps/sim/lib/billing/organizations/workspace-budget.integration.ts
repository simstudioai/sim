/**
 * Workspace credit budgets against real PostgreSQL and Redis (SIM-1156): which cap a run in a
 * budgeted workspace answers to, how its ledger rows are stamped and counted, and that parallel
 * admission, mid-run checks and the gate cache all honor the budget.
 */
import { db } from '@sim/db'
import {
  member,
  organization,
  organizationMemberUsageLimit,
  subscription,
  usageLog,
  user,
  workspace,
  workspaceUsageBudget,
} from '@sim/db/schema'
import { readTestRedisUrl } from '@sim/db/testing/test-infrastructure'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { envFlagsMock, resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { redisConfigMock, redisConfigMockFns } from '@sim/testing/mocks/redis-config.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import Redis from 'ioredis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkActorUsageCaps } from '@/lib/billing/calculations/usage-monitor'
import { releaseExecutionSlot } from '@/lib/billing/calculations/usage-reservation'
import {
  type BillingAttributionSnapshot,
  checkAttributedUsageLimits,
  resolveBillingAttribution,
} from '@/lib/billing/core/attribution'
import { readMidRunUsageVerdict, resetMidRunUsageCaches } from '@/lib/billing/core/mid-run-usage'
import { resolveBudgetMonth } from '@/lib/billing/core/reporting-period'
import { readSoftMemberUsage } from '@/lib/billing/core/reporting-usage-cache'
import { checkIngestionUsageLimits, resetUsageGateCache } from '@/lib/billing/core/usage-gate-cache'
import { recordCumulativeUsage, recordUsage } from '@/lib/billing/core/usage-log'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'
import {
  getOrgMemberUsageForBillingPeriod,
  getOrgMemberUsageForCurrentPeriod,
} from '@/lib/billing/organizations/member-limits'
import { ADMISSION_REJECTION_CODE } from '@/lib/core/admission/rejection'
import {
  prepareWorkflowExecutionAdmission,
  WorkflowExecutionAdmissionError,
} from '@/lib/workflows/execution-admission'
import { WORKSPACE_MODE } from '@/lib/workspaces/policy'

vi.mock('@/lib/core/config/env-flags', () => envFlagsMock)
vi.mock('@/lib/core/config/redis', () => redisConfigMock)

const DAY_MS = 86_400_000

function newFixture() {
  return {
    orgId: generateId(),
    ownerId: generateId(),
    memberId: generateId(),
    subscriptionId: generateId(),
    /** Has a credit budget in most tests. */
    budgeted: generateId(),
    /** Never has a budget. */
    plain: generateId(),
  }
}

let f = newFixture()
let redis: Redis
const reservations: string[] = []

async function seed(options: { defaultLimitDollars?: string | null } = {}) {
  const now = new Date()
  await db.insert(user).values(
    [f.ownerId, f.memberId].map((id) => ({
      id,
      name: `Fixture ${id}`,
      email: `${id}@workspace-budget.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values({
    id: f.orgId,
    name: 'Workspace budget fixture',
    slug: `workspace-budget-${f.orgId}`,
    orgUsageLimit: '1000',
    defaultMemberUsageLimit: options.defaultLimitDollars ?? null,
    createdAt: now,
  })
  await db.insert(member).values([
    { id: generateId(), userId: f.ownerId, organizationId: f.orgId, role: 'owner' },
    { id: generateId(), userId: f.memberId, organizationId: f.orgId, role: 'member' },
  ])
  await db.insert(subscription).values({
    id: f.subscriptionId,
    plan: 'enterprise',
    referenceId: f.orgId,
    status: 'active',
    metadata: { workspaces: 'unlimited' },
    periodStart: new Date(now.getTime() - DAY_MS),
    periodEnd: new Date(now.getTime() + 29 * DAY_MS),
  })
  for (const id of [f.budgeted, f.plain]) {
    await insertWorkspaceFixture(db, {
      id,
      name: `Budget ${id}`,
      ownerId: f.ownerId,
      organizationId: f.orgId,
      workspaceMode: WORKSPACE_MODE.ORGANIZATION,
      billedAccountUserId: f.ownerId,
    })
  }
}

async function setBudget(dollars: string, workspaceId = f.budgeted) {
  await db
    .insert(workspaceUsageBudget)
    .values({ workspaceId, organizationId: f.orgId, usageLimit: dollars })
    .onConflictDoUpdate({
      target: workspaceUsageBudget.workspaceId,
      set: { usageLimit: dollars, updatedAt: new Date() },
    })
}

async function clearBudget(workspaceId = f.budgeted) {
  await db.delete(workspaceUsageBudget).where(eq(workspaceUsageBudget.workspaceId, workspaceId))
}

async function insertOtherOrganization() {
  const id = generateId()
  await db.insert(organization).values({
    id,
    name: 'Other org',
    slug: `workspace-budget-other-${id}`,
    createdAt: new Date(),
  })
  return id
}

function attribution(workspaceId: string, actorUserId = f.memberId) {
  return resolveBillingAttribution({ actorUserId, workspaceId })
}

function periodOf(snapshot: BillingAttributionSnapshot) {
  return {
    start: new Date(snapshot.billingPeriod.start),
    end: new Date(snapshot.billingPeriod.end),
    ...(snapshot.billingPeriod.source ? { source: snapshot.billingPeriod.source } : {}),
  }
}

/** A member's ledger row billed to the organization in `period`, in the unbudgeted workspace. */
function ledgerRow(
  period: { start: Date; end: Date },
  createdAt: Date,
  cost: string,
  overrides: Partial<typeof usageLog.$inferInsert> = {}
): typeof usageLog.$inferInsert {
  return {
    id: generateId(),
    userId: f.memberId,
    category: 'model',
    source: 'workflow',
    description: 'ledger fixture',
    cost,
    billingEntityType: 'organization',
    billingEntityId: f.orgId,
    billingPeriodStart: period.start,
    billingPeriodEnd: period.end,
    workspaceId: f.plain,
    createdAt,
    ...overrides,
  }
}

/** Records spend the way every metered path does, through the ledger writer. */
async function spend(workspaceId: string, cost: number, userId = f.memberId) {
  const snapshot = await attribution(workspaceId, userId)
  await recordUsage({
    userId,
    workspaceId,
    billingEntity: { type: 'organization', id: f.orgId },
    billingPeriod: periodOf(snapshot),
    entries: [
      {
        category: 'model',
        source: 'workflow',
        description: 'budget test',
        cost,
        eventKey: generateId(),
      },
    ],
  })
}

async function memberUsage() {
  return getOrgMemberUsageForBillingPeriod(
    f.orgId,
    f.memberId,
    periodOf(await attribution(f.plain))
  )
}

async function stamps() {
  const rows = await db
    .select({ cost: usageLog.cost, stamp: usageLog.budgetWorkspaceId })
    .from(usageLog)
    .where(eq(usageLog.billingEntityId, f.orgId))
    .orderBy(usageLog.createdAt)
  return rows.map((row) => ({ cost: Number(row.cost), stamp: row.stamp }))
}

function admit(root: BillingAttributionSnapshot, target: string) {
  const executionId = generateId()
  reservations.push(executionId)
  return prepareWorkflowExecutionAdmission(
    { userId: f.memberId, billingAttribution: root },
    target,
    executionId
  ).then(
    () => ({ executionId, error: null }),
    (error: unknown) => ({ executionId, error })
  )
}

beforeAll(async () => {
  redis = new Redis(readTestRedisUrl(), { lazyConnect: true, maxRetriesPerRequest: 0 })
  await redis.connect()
})

beforeEach(() => {
  setEnvFlags({ isHosted: true, isBillingEnabled: true })
  redisConfigMockFns.mockGetRedisClient.mockReturnValue(redis)
  resetUsageGateCache()
  resetMidRunUsageCaches()
  f = newFixture()
})

afterEach(async () => {
  await Promise.all(reservations.splice(0).map(releaseExecutionSlot))
  await db.delete(usageLog).where(eq(usageLog.billingEntityId, f.orgId))
  await db.delete(workspaceUsageBudget).where(eq(workspaceUsageBudget.organizationId, f.orgId))
  await deleteWorkspaceFixture(db, inArray(workspace.id, [f.budgeted, f.plain]))
  await db.delete(subscription).where(eq(subscription.referenceId, f.orgId))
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

describe('workspace credit budgets on PostgreSQL and Redis', () => {
  it('admits a member at their cap in a budgeted workspace without growing their member usage', async () => {
    await seed({ defaultLimitDollars: '1' })
    await setBudget('5')
    await spend(f.plain, 1)

    expect(await checkAttributedUsageLimits(await attribution(f.plain))).toMatchObject({
      isExceeded: true,
      scope: 'member',
    })
    const budgeted = await checkAttributedUsageLimits(await attribution(f.budgeted))
    expect(budgeted).toMatchObject({
      isExceeded: false,
      workspaceUsage: { currentUsage: 0, limit: 5 },
    })
    expect(budgeted.memberUsage).toBeUndefined()

    await spend(f.budgeted, 2)

    expect(await memberUsage()).toBe(1)
    expect(await getOrgMemberUsageForCurrentPeriod(f.orgId, f.memberId)).toBe(1)
  })

  it('refuses a spent budget with workspace scope, its message and a 402', async () => {
    await seed()
    await setBudget('1')
    await spend(f.budgeted, 1)

    const gate = await checkAttributedUsageLimits(await attribution(f.budgeted))
    expect(gate).toMatchObject({
      isExceeded: true,
      scope: 'workspace',
      workspaceUsage: { currentUsage: 1, limit: 1 },
      message: `Workspace credit budget reached: ${dollarsToCredits(1).toLocaleString()} of ${dollarsToCredits(1).toLocaleString()} credits used in this workspace this month. Ask a workspace admin to request a higher budget.`,
    })

    const { error } = await admit(await attribution(f.plain), f.budgeted)
    expect(error).toBeInstanceOf(WorkflowExecutionAdmissionError)
    expect(error).toMatchObject({ statusCode: 402, message: gate.message })
  })

  it('refuses at reservation when the budget cannot cover one more base charge', async () => {
    await seed()
    await setBudget('1')
    await spend(f.budgeted, 0.998)

    expect(await checkAttributedUsageLimits(await attribution(f.budgeted))).toMatchObject({
      isExceeded: false,
    })
    const { error } = await admit(await attribution(f.plain), f.budgeted)
    expect(error).toBeInstanceOf(WorkflowExecutionAdmissionError)
    expect(error).toMatchObject({
      statusCode: 402,
      code: ADMISSION_REJECTION_CODE.USAGE_LIMIT_EXCEEDED,
      message: 'Target workspace credit budget is reached',
    })
  })

  it('admits only as many parallel runs as the budget leaves headroom for, then frees them', async () => {
    await seed({ defaultLimitDollars: '0' })
    await setBudget('0.02')
    await spend(f.budgeted, 0.01)
    const root = await attribution(f.plain)

    const results = await Promise.all(Array.from({ length: 10 }, () => admit(root, f.budgeted)))

    const admitted = results.filter((result) => result.error === null)
    expect(admitted).toHaveLength(2)
    for (const { error } of results.filter((result) => result.error !== null)) {
      expect(error).toBeInstanceOf(WorkflowExecutionAdmissionError)
      expect((error as Error).message).toBe(
        'Target workspace credit budget headroom is currently exhausted'
      )
    }
    const budgetKey = `usage:inflight:{org:${f.orgId}}:workspace:${f.budgeted}`
    expect(await redis.zcard(budgetKey)).toBe(2)
    expect(
      JSON.parse((await redis.get(`usage:reservation:${admitted[0].executionId}`)) ?? '{}')
    ).toMatchObject({ constraint: { kind: 'workspace', workspaceId: f.budgeted } })

    await Promise.all(admitted.map(({ executionId }) => releaseExecutionSlot(executionId)))
    expect(await redis.zcard(budgetKey)).toBe(0)
    const again = await Promise.all(Array.from({ length: 3 }, () => admit(root, f.budgeted)))
    expect(again.filter((result) => result.error === null)).toHaveLength(2)
  })

  it('keeps a member-cap pointer in the shape older pods read and releases it', async () => {
    await seed()
    await db.insert(organizationMemberUsageLimit).values({
      id: generateId(),
      organizationId: f.orgId,
      userId: f.memberId,
      usageLimit: '1',
    })
    const { executionId, error } = await admit(await attribution(f.budgeted), f.plain)
    expect(error).toBeNull()

    const pointer = JSON.parse((await redis.get(`usage:reservation:${executionId}`)) ?? '{}')
    expect(pointer).toEqual({
      version: 1,
      entityKey: `org:${f.orgId}`,
      member: { organizationId: f.orgId, actorUserId: f.memberId },
    })
    const memberKey = `usage:inflight:{org:${f.orgId}}:member:${f.orgId}:${f.memberId}`
    expect(await redis.zcard(memberKey)).toBe(1)
    await releaseExecutionSlot(executionId)
    expect(await redis.zcard(memberKey)).toBe(0)
  })

  it('stamps budgeted usage and keeps it out of the member sum through raise, clear and re-add', async () => {
    await seed()
    await setBudget('5')
    await spend(f.budgeted, 1)
    expect(await stamps()).toEqual([{ cost: 1, stamp: f.budgeted }])
    expect(await memberUsage()).toBe(0)

    await setBudget('10')
    expect(
      await checkActorUsageCaps(
        f.memberId,
        f.orgId,
        f.budgeted,
        periodOf(await attribution(f.budgeted))
      )
    ).toMatchObject({ kind: 'workspace', currentUsage: 1, limit: 10 })

    await clearBudget()
    expect(await memberUsage()).toBe(0)
    await spend(f.budgeted, 2)
    expect((await stamps()).at(-1)).toEqual({ cost: 2, stamp: null })
    expect(await memberUsage()).toBe(2)

    await setBudget('10')
    expect(
      await checkActorUsageCaps(
        f.memberId,
        f.orgId,
        f.budgeted,
        periodOf(await attribution(f.budgeted))
      )
    ).toMatchObject({ kind: 'workspace', currentUsage: 1, limit: 10 })
  })

  it('counts an unstamped row an older pod wrote in a budgeted workspace against the member cap', async () => {
    await seed()
    await setBudget('5')
    const snapshot = await attribution(f.budgeted)
    await db.insert(usageLog).values({
      id: generateId(),
      userId: f.memberId,
      category: 'model',
      source: 'workflow',
      description: 'older pod',
      cost: '1.5',
      billingEntityType: 'organization',
      billingEntityId: f.orgId,
      billingPeriodStart: new Date(snapshot.billingPeriod.start),
      billingPeriodEnd: new Date(snapshot.billingPeriod.end),
      workspaceId: f.budgeted,
    })

    expect(await memberUsage()).toBe(1.5)
    expect(
      await checkActorUsageCaps(f.memberId, f.orgId, f.budgeted, periodOf(snapshot))
    ).toMatchObject({ kind: 'workspace', currentUsage: 0 })
  })

  it('keeps a cumulative row’s stamp through top-ups and stamps a rollover by the current budget', async () => {
    await seed()
    const snapshot = await attribution(f.budgeted)
    const period = periodOf(snapshot)
    const flush = (eventKey: string, cost: number, payerSubscriptionId?: string) =>
      recordCumulativeUsage({
        userId: f.memberId,
        workspaceId: f.budgeted,
        billingEntity: { type: 'organization', id: f.orgId },
        billingPeriod: period,
        source: 'workflow',
        model: 'budget-model',
        cost,
        eventKey,
        ...(payerSubscriptionId ? { payerSubscriptionId } : {}),
      })

    await setBudget('5')
    const stamped = generateId()
    await flush(stamped, 1)
    await clearBudget()
    await flush(stamped, 3)
    expect(
      await db
        .select({ cost: usageLog.cost, stamp: usageLog.budgetWorkspaceId })
        .from(usageLog)
        .where(eq(usageLog.eventKey, stamped))
    ).toEqual([{ cost: '3', stamp: f.budgeted }])

    const rolled = generateId()
    await flush(rolled, 1, f.subscriptionId)
    await setBudget('5')
    const nextStart = new Date(period.end.getTime())
    await db
      .update(subscription)
      .set({ periodStart: nextStart, periodEnd: new Date(nextStart.getTime() + 30 * DAY_MS) })
      .where(eq(subscription.id, f.subscriptionId))
    await flush(rolled, 2, f.subscriptionId)
    const rows = await db
      .select({
        eventKey: usageLog.eventKey,
        cost: usageLog.cost,
        stamp: usageLog.budgetWorkspaceId,
      })
      .from(usageLog)
      .where(inArray(usageLog.eventKey, [rolled, `${rolled}@1`]))
      .orderBy(usageLog.eventKey)
    expect(rows).toEqual([
      { eventKey: rolled, cost: '1', stamp: null },
      { eventKey: `${rolled}@1`, cost: '1', stamp: f.budgeted },
    ])
  })

  it('stops a run whose unrecorded spend crosses the budget', async () => {
    await seed()
    await setBudget('1')
    await spend(f.budgeted, 0.5)
    const snapshot = await attribution(f.budgeted)

    expect(await readMidRunUsageVerdict(snapshot, 0.1)).toEqual({ status: 'within' })
    expect(await readMidRunUsageVerdict(snapshot, 0.6)).toEqual({
      status: 'exceeded',
      scope: 'workspace',
    })
  })

  it('never serves one workspace’s cached refusal in another', async () => {
    await seed()
    await setBudget('1')
    await spend(f.budgeted, 1)

    expect(await checkIngestionUsageLimits(await attribution(f.budgeted))).toMatchObject({
      isExceeded: true,
      scope: 'workspace',
    })
    expect(await checkIngestionUsageLimits(await attribution(f.plain))).toMatchObject({
      isExceeded: false,
    })
  })

  it('sums a budget over its month slice of a longer payer period', async () => {
    await seed()
    await setBudget('5')
    const now = new Date()
    const period = {
      start: new Date(now.getTime() - 45 * DAY_MS),
      end: new Date(now.getTime() + 320 * DAY_MS),
      source: 'stripe' as const,
    }
    const month = resolveBudgetMonth(period, now)
    expect(month.start.getTime()).toBeGreaterThan(period.start.getTime())
    const budgetedRow = (createdAt: Date, cost: string) =>
      ledgerRow(period, createdAt, cost, { workspaceId: f.budgeted, budgetWorkspaceId: f.budgeted })
    await db
      .insert(usageLog)
      .values([
        budgetedRow(new Date(month.start.getTime() - 60_000), '2'),
        budgetedRow(new Date(month.start.getTime() + 60_000), '0.25'),
      ])

    expect(await checkActorUsageCaps(f.memberId, f.orgId, f.budgeted, period)).toMatchObject({
      kind: 'workspace',
      currentUsage: 0.25,
    })
  })

  it('ignores a budget row set by another organization than the payer', async () => {
    await seed()
    const otherOrg = await insertOtherOrganization()
    try {
      await db.insert(workspaceUsageBudget).values({
        workspaceId: f.budgeted,
        organizationId: otherOrg,
        usageLimit: '0',
      })
      expect(await checkAttributedUsageLimits(await attribution(f.budgeted))).toMatchObject({
        isExceeded: false,
        memberUsage: { limit: null },
      })
      await spend(f.budgeted, 1)
      expect(await stamps()).toEqual([{ cost: 1, stamp: null }])
    } finally {
      await clearBudget()
      await db.delete(organization).where(eq(organization.id, otherOrg))
    }
  })

  it('ignores any budget on a workspace that belongs to another organization than the payer', async () => {
    await seed()
    const period = periodOf(await attribution(f.budgeted))
    const otherOrg = await insertOtherOrganization()
    const foreign = generateId()
    await insertWorkspaceFixture(db, {
      id: foreign,
      name: `Foreign ${foreign}`,
      ownerId: f.ownerId,
      organizationId: otherOrg,
      workspaceMode: WORKSPACE_MODE.ORGANIZATION,
      billedAccountUserId: f.ownerId,
    })
    try {
      for (const budgetOwner of [f.orgId, otherOrg]) {
        await db
          .insert(workspaceUsageBudget)
          .values({ workspaceId: foreign, organizationId: budgetOwner, usageLimit: '0' })
        expect(await checkActorUsageCaps(f.memberId, f.orgId, foreign, period)).toEqual({
          kind: 'member',
          isExceeded: false,
          currentUsage: 0,
          limit: null,
        })
        await recordUsage({
          userId: f.memberId,
          workspaceId: foreign,
          billingEntity: { type: 'organization', id: f.orgId },
          billingPeriod: period,
          entries: [
            {
              category: 'model',
              source: 'workflow',
              description: 'foreign',
              cost: 1,
              eventKey: generateId(),
            },
          ],
        })
        expect((await stamps()).at(-1)).toEqual({ cost: 1, stamp: null })
        await clearBudget(foreign)
      }
    } finally {
      await db.delete(usageLog).where(eq(usageLog.workspaceId, foreign))
      await clearBudget(foreign)
      await deleteWorkspaceFixture(db, eq(workspace.id, foreign))
      await db.delete(organization).where(eq(organization.id, otherOrg))
    }
  })
})

describe('a capped member’s usage over an enterprise reporting window', () => {
  /** A year-long window that started 100 days ago, so the clock is inside it. */
  function reportingWindow() {
    const start = new Date(Date.now() - 100 * DAY_MS)
    return {
      start,
      end: new Date(start.getTime() + 365 * DAY_MS),
      source: 'reporting' as const,
    }
  }

  it('counts only that member’s attributed rows in the window, net of budgeted ones, with Redis down', async () => {
    redisConfigMockFns.mockGetRedisClient.mockReturnValue(null)
    await seed({ defaultLimitDollars: '10' })
    const otherOrg = await insertOtherOrganization()
    const period = reportingWindow()
    const dayAgo = new Date(Date.now() - DAY_MS)
    try {
      await db.insert(usageLog).values([
        ledgerRow(period, period.start, '1'),
        ledgerRow(period, dayAgo, '2'),
        ledgerRow(period, dayAgo, '4', { budgetWorkspaceId: f.budgeted }),
        ledgerRow(period, new Date(period.start.getTime() - 1), '8'),
        ledgerRow(period, period.end, '16'),
        ledgerRow(period, dayAgo, '32', { userId: f.ownerId }),
        ledgerRow(period, dayAgo, '64', { billingEntityId: otherOrg, workspaceId: null }),
        ledgerRow(period, dayAgo, '128', {
          billingEntityType: null,
          billingEntityId: null,
          billingPeriodStart: null,
          billingPeriodEnd: null,
        }),
      ])

      expect(await checkActorUsageCaps(f.memberId, f.orgId, f.plain, period)).toMatchObject({
        kind: 'member',
        currentUsage: 3,
        limit: 10,
      })
      expect(await getOrgMemberUsageForBillingPeriod(f.orgId, f.ownerId, period)).toBe(32)
    } finally {
      await db.delete(usageLog).where(eq(usageLog.billingEntityId, otherOrg))
      await db.delete(usageLog).where(eq(usageLog.userId, f.memberId))
      await db.delete(organization).where(eq(organization.id, otherOrg))
    }
  })

  it('counts new spend at once but not a row written behind the stored prefix’s cutoff', async () => {
    await seed({ defaultLimitDollars: '10' })
    const period = reportingWindow()
    await db
      .insert(usageLog)
      .values([
        ledgerRow(period, new Date(Date.now() - DAY_MS), '6'),
        ledgerRow(period, new Date(Date.now() - DAY_MS), '1', { budgetWorkspaceId: f.budgeted }),
      ])
    // A member page's read sums every member's window once and stores it as the prefix.
    await readSoftMemberUsage({ type: 'organization', id: f.orgId }, period)

    await db
      .insert(usageLog)
      .values([
        ledgerRow(period, new Date(), '3.5'),
        ledgerRow(period, new Date(Date.now() - 2 * DAY_MS), '100'),
      ])

    expect(await checkActorUsageCaps(f.memberId, f.orgId, f.plain, period)).toMatchObject({
      kind: 'member',
      currentUsage: 9.5,
    })
  })
})

describe('a member’s usage over a Stripe period', () => {
  it('sums attributed rows by period stamp and legacy rows by creation time in the organization’s workspaces', async () => {
    await seed()
    const otherOrg = await insertOtherOrganization()
    const otherOrgWorkspace = generateId()
    await insertWorkspaceFixture(db, {
      id: otherOrgWorkspace,
      name: `Other ${otherOrgWorkspace}`,
      ownerId: f.ownerId,
      organizationId: otherOrg,
      workspaceMode: WORKSPACE_MODE.ORGANIZATION,
      billedAccountUserId: f.ownerId,
    })
    const period = {
      start: new Date(Date.now() - 10 * DAY_MS),
      end: new Date(Date.now() + 20 * DAY_MS),
      source: 'stripe' as const,
    }
    const dayAgo = new Date(Date.now() - DAY_MS)
    const assignedAt = new Date(Date.now() - 5 * DAY_MS)
    await db
      .update(workspace)
      .set({ organizationAssignedAt: assignedAt })
      .where(eq(workspace.id, f.budgeted))
    const legacy = {
      billingEntityType: null,
      billingEntityId: null,
      billingPeriodStart: null,
      billingPeriodEnd: null,
    }
    try {
      await db.insert(usageLog).values([
        ledgerRow(period, dayAgo, '1'),
        ledgerRow(period, new Date(period.start.getTime() - DAY_MS), '2'),
        ledgerRow(period, dayAgo, '4', { budgetWorkspaceId: f.budgeted }),
        ledgerRow({ start: period.end, end: new Date(period.end.getTime() + DAY_MS) }, dayAgo, '8'),
        ledgerRow(period, dayAgo, '16', { userId: f.ownerId }),
        ledgerRow(period, dayAgo, '32', { billingEntityId: otherOrg, workspaceId: null }),
        ledgerRow(period, period.start, '64', legacy),
        ledgerRow(period, period.end, '128', legacy),
        ledgerRow(period, new Date(period.start.getTime() - 1), '256', legacy),
        ledgerRow(period, new Date(assignedAt.getTime() - 1), '512', {
          ...legacy,
          workspaceId: f.budgeted,
        }),
        ledgerRow(period, assignedAt, '1024', { ...legacy, workspaceId: f.budgeted }),
        ledgerRow(period, dayAgo, '2048', { ...legacy, workspaceId: null }),
        ledgerRow(period, dayAgo, '4096', { ...legacy, userId: f.ownerId }),
        ledgerRow(period, dayAgo, '8192', { ...legacy, workspaceId: otherOrgWorkspace }),
      ])

      expect(await getOrgMemberUsageForBillingPeriod(f.orgId, f.memberId, period)).toBe(1091)
      expect(await getOrgMemberUsageForBillingPeriod(f.orgId, f.ownerId, period)).toBe(4112)
    } finally {
      await db.delete(usageLog).where(inArray(usageLog.userId, [f.memberId, f.ownerId]))
      await deleteWorkspaceFixture(db, eq(workspace.id, otherOrgWorkspace))
      await db.delete(organization).where(eq(organization.id, otherOrg))
    }
  })
})

describe('resolveBudgetMonth', () => {
  const at = (iso: string) => new Date(iso)

  it.each([
    {
      name: 'keeps a monthly Stripe period',
      period: {
        start: at('2026-03-15T10:00:00Z'),
        end: at('2026-04-15T10:00:00Z'),
        source: 'stripe' as const,
      },
      now: at('2026-03-20T00:00:00Z'),
      month: { start: at('2026-03-15T10:00:00Z'), end: at('2026-04-15T10:00:00Z') },
    },
    {
      name: 'slices an annual Stripe period by months anchored on its start, clamping short months',
      period: {
        start: at('2026-01-31T12:00:00Z'),
        end: at('2027-01-31T12:00:00Z'),
        source: 'stripe' as const,
      },
      now: at('2026-03-05T00:00:00Z'),
      month: { start: at('2026-02-28T12:00:00Z'), end: at('2026-03-31T12:00:00Z') },
    },
    {
      name: 'slices an annual reporting window',
      period: {
        start: at('2026-01-01T00:00:00Z'),
        end: at('2027-01-01T00:00:00Z'),
        source: 'reporting' as const,
      },
      now: at('2026-12-20T00:00:00Z'),
      month: { start: at('2026-12-01T00:00:00Z'), end: at('2027-01-01T00:00:00Z') },
    },
    {
      name: 'ends the last slice with the period',
      period: {
        start: at('2026-01-31T00:00:00Z'),
        end: at('2027-01-15T00:00:00Z'),
        source: 'stripe' as const,
      },
      now: at('2027-01-10T00:00:00Z'),
      month: { start: at('2026-12-31T00:00:00Z'), end: at('2027-01-15T00:00:00Z') },
    },
    {
      name: 'uses the UTC calendar month for the open window',
      period: {
        start: new Date(0),
        end: new Date(Date.UTC(9999, 11, 31)),
        source: 'default' as const,
      },
      now: at('2026-07-14T23:00:00Z'),
      month: { start: at('2026-07-01T00:00:00Z'), end: at('2026-08-01T00:00:00Z') },
    },
  ])('$name', ({ period, now, month }) => {
    expect(resolveBudgetMonth(period, now)).toEqual(month)
  })
})
