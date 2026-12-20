/**
 * The organization's default member credit cap against real PostgreSQL and Redis: who it applies
 * to, what outranks it, and that admission headroom follows it.
 */
import { recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import {
  member,
  organization,
  organizationMemberUsageLimit,
  outboxEvent,
  permissions,
  scimConnection,
  scimProjectionGrant,
  scimUser,
  subscription,
  usageLog,
  user,
  userStats,
  workspace,
} from '@sim/db/schema'
import { readTestRedisUrl } from '@sim/db/testing/test-infrastructure'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { createRouteContext } from '@sim/testing/helpers/http'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { envFlagsMock, resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { redisConfigMock, redisConfigMockFns } from '@sim/testing/mocks/redis-config.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import Redis from 'ioredis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getDashboardOrganization,
  transferDashboardOrganizationOwnership,
} from '@/lib/admin/dashboard'
import { transferAdminOrganizationOwnership } from '@/lib/admin/organizations/application'
import { removeAdminWorkspaceMemberByUser } from '@/lib/admin/workspaces/members'
import {
  getOrganizationMemberUsageLimit,
  updateOrganizationDefaultMemberUsageLimit,
  updateOrganizationMemberUsageLimit,
  type UpdateOrganizationMemberUsageLimitInput,
} from '@/lib/billing/application/member-usage-limits/use-cases'
import { checkActorUsageCaps } from '@/lib/billing/calculations/usage-monitor'
import { releaseExecutionSlot } from '@/lib/billing/calculations/usage-reservation'
import {
  resolveBillingAttribution,
  resolveSystemBillingAttribution,
  resolveSystemOrganizationBillingAttribution,
} from '@/lib/billing/core/attribution'
import { checkIngestionUsageLimits, resetUsageGateCache } from '@/lib/billing/core/usage-gate-cache'
import { getOrgMemberUsageLimit } from '@/lib/billing/organizations/member-limits'
import {
  acquireOrganizationMutationLock,
  ensureUserInOrganization,
  removeUserFromOrganization,
  transferOrganizationOwnership,
} from '@/lib/billing/organizations/membership'
import { OrganizationAdminRequiredError } from '@/lib/core/application/organization-role'
import {
  prepareWorkflowExecutionAdmission,
  WorkflowExecutionAdmissionError,
} from '@/lib/workflows/execution-admission'
import { removeWorkspaceMember } from '@/lib/workspaces/application/remove-member'
import { detachOrganizationWorkspacesTx } from '@/lib/workspaces/organization-workspaces'
import { WORKSPACE_MODE } from '@/lib/workspaces/policy'
import { POST as transferOwnershipRoute } from '@/app/api/organizations/[id]/transfer-ownership/route'
import { reconcileUsersProjection } from '@/ee/scim/lib/projection/reconcile-user'

vi.mock('@/lib/auth', () => authMock)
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
    adminId: generateId(),
    externalId: generateId(),
  }
}

let f = newFixture()
let redis: Redis
const reservations: string[] = []
const workspaceIds: string[] = []
const DAY_MS = 86_400_000

async function seed(defaultLimitDollars: string | null) {
  const now = new Date()
  await db.insert(user).values(
    [f.ownerId, f.memberId, f.adminId, f.externalId].map((id) => ({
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
    { id: generateId(), userId: f.adminId, organizationId: f.orgId, role: 'admin' },
  ])
}

/** An active plan with headroom, so only a member cap can refuse. */
async function payForOrganization() {
  const now = new Date()
  await db.insert(subscription).values({
    id: generateId(),
    plan: 'enterprise',
    referenceId: f.orgId,
    status: 'active',
    metadata: { workspaces: 'unlimited' },
    periodStart: new Date(now.getTime() - DAY_MS),
    periodEnd: new Date(now.getTime() + 29 * DAY_MS),
  })
  await db.update(organization).set({ orgUsageLimit: '1000' }).where(eq(organization.id, f.orgId))
}

async function createTeamWorkspace(name: string): Promise<string> {
  const id = generateId()
  await insertWorkspaceFixture(db, {
    id,
    name,
    ownerId: f.ownerId,
    organizationId: f.orgId,
    workspaceMode: WORKSPACE_MODE.ORGANIZATION,
    billedAccountUserId: f.ownerId,
  })
  workspaceIds.push(id)
  return id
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

/** Two of the organization's workspaces. */
async function seedWorkspaces(): Promise<[string, string]> {
  const ids: [string, string] = [
    await createTeamWorkspace('Default cap root'),
    await createTeamWorkspace('Default cap target'),
  ]
  for (const id of ids) await grantAccess(id, f.ownerId, 'admin')
  return ids
}

async function grantAccess(
  workspaceId: string,
  userId: string,
  permissionType: 'admin' | 'write' = 'write'
) {
  await db.insert(permissions).values({
    id: generateId(),
    userId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType,
  })
}

const removeAsWorkspaceAdmin = (workspaceId: string) =>
  removeWorkspaceMember.execute({
    principal: { kind: 'session', userId: f.ownerId, sessionId: `session-${f.ownerId}` },
    input: { workspaceId, userId: f.externalId },
  })

const removeWithAdminApi = (workspaceId: string) =>
  removeAdminWorkspaceMemberByUser.execute({
    principal: { kind: 'admin', credential: { kind: 'environment' }, access: 'write' },
    input: { workspaceId, userId: f.externalId },
  })

const leaveWorkspace = (workspaceId: string) =>
  removeWorkspaceMember.execute({
    principal: { kind: 'session', userId: f.externalId, sessionId: `session-${f.externalId}` },
    input: { workspaceId, userId: f.externalId },
  })

/** Reconciles a directory that granted the workspace and no longer maps it. */
async function withdrawByDirectory(workspaceId: string) {
  const [connectionId, scimUserId] = [`connection-${f.orgId}`, `scim-${f.externalId}`]
  const email = `${f.externalId}@default-cap.test`
  await db
    .insert(scimConnection)
    .values({ id: connectionId, organizationId: f.orgId, status: 'active', settings: {} })
    .onConflictDoNothing()
  await db
    .insert(scimUser)
    .values({
      id: scimUserId,
      connectionId,
      userId: f.externalId,
      userName: email,
      orderKey: f.externalId,
      attributes: {
        userName: email,
        active: true,
        displayName: 'External',
        name: { formatted: 'External' },
        emails: [{ value: email, primary: true, type: 'work' }],
      },
    })
    .onConflictDoNothing()
  await db.insert(scimProjectionGrant).values({
    id: generateId(),
    connectionId,
    scimUserId,
    targetKind: 'workspace',
    targetId: workspaceId,
    permissionType: 'write',
  })
  await db.transaction((tx) =>
    reconcileUsersProjection(tx, {
      connectionId,
      organizationId: f.orgId,
      scimUserIds: [scimUserId],
    })
  )
}

const externalLimit = () => getOrgMemberUsageLimit(f.orgId, f.externalId)

/** An enterprise organization where the member has spent `spentDollars`, and the runs it admits. */
async function seedAdmission(spentDollars: string) {
  await payForOrganization()
  const [root, target] = await seedWorkspaces()
  const rootAttribution = await resolveBillingAttribution({
    actorUserId: f.memberId,
    workspaceId: root,
  })
  await db.insert(usageLog).values({
    id: generateId(),
    userId: f.memberId,
    category: 'model',
    source: 'workflow',
    description: 'default cap test',
    cost: spentDollars,
    billingEntityType: 'organization',
    billingEntityId: f.orgId,
    billingPeriodStart: new Date(rootAttribution.billingPeriod.start),
    billingPeriodEnd: new Date(rootAttribution.billingPeriod.end),
    workspaceId: root,
  })

  return { rootAttribution, target }
}

/** Admits a run of the member's into `target`, started from another workspace as a child call is. */
function admitRun({ rootAttribution, target }: Awaited<ReturnType<typeof seedAdmission>>) {
  const executionId = generateId()
  reservations.push(executionId)
  return prepareWorkflowExecutionAdmission(
    { userId: f.memberId, billingAttribution: rootAttribution },
    target,
    executionId
  )
}

/** Removes the member from the organization, then adds them back as an accepted re-invite does. */
async function leaveAndRejoin() {
  const [membership] = await db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, f.orgId), eq(member.userId, f.memberId)))
  const removal = await removeUserFromOrganization({
    userId: f.memberId,
    organizationId: f.orgId,
    memberId: membership.id,
    skipBillingLogic: true,
  })
  expect(removal).toMatchObject({ success: true })
  const rejoined = await ensureUserInOrganization({
    userId: f.memberId,
    organizationId: f.orgId,
    role: 'member',
    skipSeatValidation: true,
  })
  expect(rejoined).toMatchObject({ success: true, alreadyMember: false })
}

function check(userId: string) {
  return checkActorUsageCaps(userId, f.orgId, null, period)
}

function setOwnLimit(
  userId: string,
  creditLimit: UpdateOrganizationMemberUsageLimitInput['creditLimit'],
  actorUserId = f.ownerId
) {
  /** The use case's `execute` is typed by its operation's input, which omits the cap itself. */
  const input: UpdateOrganizationMemberUsageLimitInput = {
    organizationId: f.orgId,
    userId,
    creditLimit,
  }
  return updateOrganizationMemberUsageLimit.execute({
    principal: { kind: 'session', userId: actorUserId, sessionId: `session-${actorUserId}` },
    input,
  })
}

const transferOwnership = (currentOwnerUserId: string, newOwnerUserId: string) =>
  transferOrganizationOwnership({ organizationId: f.orgId, currentOwnerUserId, newOwnerUserId })

/** The route the settings dialog calls, as the current owner. */
async function transferFromSettings({
  alsoLeave,
  left = alsoLeave,
}: {
  alsoLeave: boolean
  left?: boolean
}) {
  authMockFns.mockGetSession.mockResolvedValue({
    user: { id: f.ownerId, name: 'Owner', email: `${f.ownerId}@default-cap.test` },
    session: { token: `token-${f.ownerId}` },
  })
  const response = await transferOwnershipRoute(
    createMockRequest('POST', { newOwnerUserId: f.memberId, alsoLeave }),
    createRouteContext({ id: f.orgId })
  )
  expect(await response.json()).toMatchObject({ transferred: true, left })
}

const transferWithAdminApi = () =>
  transferAdminOrganizationOwnership.execute({
    principal: { kind: 'admin', credential: { kind: 'environment' }, access: 'write' },
    input: { organizationId: f.orgId, newOwnerUserId: f.memberId },
  })

const transferWithDashboard = () =>
  transferDashboardOrganizationOwnership(f.orgId, f.memberId, {
    id: null,
    name: 'Admin',
    email: 'admin@default-cap.test',
  })

const memberLimitRows = () =>
  db
    .select({
      userId: organizationMemberUsageLimit.userId,
      usageLimit: organizationMemberUsageLimit.usageLimit,
    })
    .from(organizationMemberUsageLimit)
    .where(eq(organizationMemberUsageLimit.organizationId, f.orgId))

/** Resolves once another session waits on a lock the given backend holds. */
const waitForSessionBlockedBy = (pid: number) =>
  vi.waitFor(
    async () => {
      const [waiting] = await db.execute<{ pid: number }>(sql`
        SELECT pid FROM pg_stat_activity
        WHERE datname = current_database() AND ${pid}::int = ANY(pg_blocking_pids(pid))
      `)
      expect(waiting).toBeDefined()
    },
    { timeout: 5_000, interval: 25 }
  )

beforeAll(async () => {
  redis = new Redis(readTestRedisUrl(), { lazyConnect: true, maxRetriesPerRequest: 0 })
  await redis.connect()
})

beforeEach(() => {
  setEnvFlags({ isHosted: true, isBillingEnabled: true })
  redisConfigMockFns.mockGetRedisClient.mockReturnValue(redis)
  vi.mocked(recordAudit).mockClear()
  resetUsageGateCache()
  f = newFixture()
})

afterEach(async () => {
  await Promise.all(reservations.splice(0).map(releaseExecutionSlot))
  await db.delete(outboxEvent).where(sql`${outboxEvent.payload} ->> 'organizationId' = ${f.orgId}`)
  await db.delete(usageLog).where(eq(usageLog.billingEntityId, f.orgId))
  if (workspaceIds.length) {
    await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds.splice(0)))
  }
  await db.delete(subscription).where(eq(subscription.referenceId, f.orgId))
  await db
    .delete(organizationMemberUsageLimit)
    .where(eq(organizationMemberUsageLimit.organizationId, f.orgId))
  await db.delete(member).where(eq(member.organizationId, f.orgId))
  await db.delete(organization).where(eq(organization.id, f.orgId))
  await db.delete(user).where(inArray(user.id, [f.ownerId, f.memberId, f.adminId, f.externalId]))
})

afterAll(async () => {
  resetEnvFlagsMock()
  await redis?.quit()
  await db.$client.end()
})

describe('default member credit cap on PostgreSQL', () => {
  it('refuses members and admins without their own cap at the default, but never the owner', async () => {
    await seed('1')
    for (const userId of [f.memberId, f.adminId, f.ownerId]) await spend(userId, '1')

    expect(await check(f.memberId)).toMatchObject({ isExceeded: true, currentUsage: 1, limit: 1 })
    expect(await check(f.adminId)).toMatchObject({ isExceeded: true, currentUsage: 1, limit: 1 })
    expect(await check(f.ownerId)).toMatchObject({ isExceeded: false, limit: null })
  })

  it('refuses the owner at a cap of their own', async () => {
    await seed('1')
    await spend(f.ownerId, '1')
    await setOwnLimit(f.ownerId, 200)

    expect(await check(f.ownerId)).toMatchObject({ isExceeded: true, limit: 1 })
  })

  it('reports the default as applying to everyone but the owner', async () => {
    await seed('1')
    const read = (userId: string) =>
      getOrganizationMemberUsageLimit.execute({
        principal: { kind: 'session', userId: f.ownerId, sessionId: `session-${f.ownerId}` },
        input: { organizationId: f.orgId, userId },
      })

    expect(await read(f.ownerId)).toMatchObject({
      creditLimit: null,
      limitSource: 'none',
      memberCreditLimit: null,
      defaultCreditLimit: 200,
      isOrganizationOwner: true,
    })
    expect(await read(f.adminId)).toMatchObject({
      creditLimit: 200,
      limitSource: 'organization_default',
      isOrganizationOwner: false,
    })

    const dashboard = await getDashboardOrganization(f.orgId)
    const sources = new Map(
      dashboard?.members.map((row) => [
        row.userId,
        [row.effectiveUsageLimitDollars, row.usageLimitSource],
      ])
    )
    expect(sources.get(f.ownerId)).toEqual([null, 'none'])
    expect(sources.get(f.adminId)).toEqual([1, 'organization_default'])
  })

  it('admits organization-wide system work attributed to an owner over the default', async () => {
    await seed('0')
    await payForOrganization()

    expect(
      await checkIngestionUsageLimits(await resolveSystemOrganizationBillingAttribution(f.orgId))
    ).toMatchObject({ isExceeded: false })
  })

  it('keeps automated work and both people running when ownership moves to a member at their limit', async () => {
    await seed('0')
    await payForOrganization()
    const workspaceId = await createTeamWorkspace('Ownership transfer')
    const ownWork = async (actorUserId: string) =>
      checkIngestionUsageLimits(await resolveBillingAttribution({ actorUserId, workspaceId }))
    const systemWork = async () =>
      checkIngestionUsageLimits(await resolveSystemBillingAttribution(workspaceId))
    await setOwnLimit(f.memberId, 0)
    expect(await systemWork()).toMatchObject({ isExceeded: false })
    expect(await ownWork(f.memberId)).toMatchObject({ isExceeded: true, scope: 'member' })

    expect(await transferOwnership(f.ownerId, f.memberId)).toMatchObject({
      success: true,
      newOwnerCreditLimitCleared: 0,
      formerOwnerSetToNoLimit: true,
    })

    expect((await resolveSystemBillingAttribution(workspaceId)).actorUserId).toBe(f.memberId)
    expect(await systemWork()).toMatchObject({ isExceeded: false })
    expect(await ownWork(f.ownerId)).toMatchObject({ isExceeded: false })

    await setOwnLimit(f.ownerId, null)
    resetUsageGateCache()
    expect(await ownWork(f.ownerId)).toMatchObject({ isExceeded: true, scope: 'member' })
  })

  it('keeps a former owner’s own limit', async () => {
    await seed('10')
    await setOwnLimit(f.ownerId, 400)

    await transferOwnership(f.ownerId, f.memberId)

    expect(await memberLimitRows()).toEqual([{ userId: f.ownerId, usageLimit: '2' }])
  })

  it('exempts nobody when the organization has no default', async () => {
    await seed(null)

    await transferOwnership(f.ownerId, f.memberId)

    expect(await memberLimitRows()).toEqual([])
  })

  it('leaves both people without a limit when ownership goes back and forth', async () => {
    await seed('1')
    await transferOwnership(f.ownerId, f.memberId)
    await setOwnLimit(f.ownerId, 200, f.memberId)

    await transferOwnership(f.memberId, f.ownerId)
    expect(await getOrgMemberUsageLimit(f.orgId, f.ownerId)).toMatchObject({ limit: null })
    expect(await getOrgMemberUsageLimit(f.orgId, f.memberId)).toMatchObject({ limit: null })

    await transferOwnership(f.ownerId, f.memberId)
    expect(await getOrgMemberUsageLimit(f.orgId, f.ownerId)).toMatchObject({ limit: null })
    expect(await getOrgMemberUsageLimit(f.orgId, f.memberId)).toMatchObject({ limit: null })
  })

  it.each([
    ['the owner, staying', () => transferFromSettings({ alsoLeave: false }), true],
    ['the owner, leaving', () => transferFromSettings({ alsoLeave: true }), false],
    ['the Admin API', transferWithAdminApi, true],
    ['the admin dashboard', transferWithDashboard, true],
  ])('records the limits a transfer by %s changed', async (_by, transfer, formerOwnerStays) => {
    await seed('1')
    await setOwnLimit(f.memberId, 400)
    vi.mocked(recordAudit).mockClear()

    await transfer()

    expect(vi.mocked(recordAudit).mock.calls[0][0].metadata).toMatchObject({
      newOwnerCreditLimitCleared: 400,
      formerOwnerSetToNoLimit: true,
    })
    expect(await memberLimitRows()).toEqual(
      formerOwnerStays ? [{ userId: f.ownerId, usageLimit: null }] : []
    )
  })

  it('keeps a former owner running when leaving fails after the transfer', async () => {
    await seed('1')
    await spend(f.ownerId, '1')
    await db.execute(sql`
      CREATE FUNCTION refuse_member_delete() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'member delete refused'; END $$
    `)
    await db.execute(sql`
      CREATE TRIGGER refuse_member_delete BEFORE DELETE ON member
      FOR EACH ROW EXECUTE FUNCTION refuse_member_delete()
    `)
    try {
      await transferFromSettings({ alsoLeave: true, left: false })
    } finally {
      await db.execute(sql`DROP FUNCTION refuse_member_delete() CASCADE`)
    }

    expect(await check(f.ownerId)).toMatchObject({ isExceeded: false, limit: null })
  })

  it('transfers ownership while billing settlement locks the owner’s usage, then the organization', async () => {
    await seed('1')
    await db
      .insert(userStats)
      .values({ id: generateId(), userId: f.ownerId, billedOverageThisPeriod: '5' })
    const held = createDeferred<number>()
    const lockOrganization = createDeferred<void>()
    const settlement = db.transaction(async (tx) => {
      await tx.select().from(userStats).where(eq(userStats.userId, f.ownerId)).for('update')
      const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      held.resolve(connection.pid)
      await lockOrganization.promise
      await tx.select().from(organization).where(eq(organization.id, f.orgId)).for('update')
    })
    void settlement.catch((error: unknown) => held.reject(error))
    const settlementPid = await held.promise
    const transfer = transferOwnership(f.ownerId, f.memberId)
    try {
      await waitForSessionBlockedBy(settlementPid)
    } finally {
      lockOrganization.resolve()
    }

    const [settled, transferred] = await Promise.allSettled([settlement, transfer])
    expect(settled.status).toBe('fulfilled')
    expect(transferred).toMatchObject({ status: 'fulfilled', value: { success: true } })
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

  it('admits an unlimited member past the default until their setting is cleared', async () => {
    await seed('0.02')
    const admission = await seedAdmission('1')
    const refusal = { statusCode: 402, message: expect.stringContaining('Member credit limit') }
    await expect(admitRun(admission)).rejects.toMatchObject(refusal)

    await setOwnLimit(f.memberId, 'unlimited')
    expect(
      await db
        .select({ usageLimit: organizationMemberUsageLimit.usageLimit })
        .from(organizationMemberUsageLimit)
        .where(eq(organizationMemberUsageLimit.organizationId, f.orgId))
    ).toEqual([{ usageLimit: null }])
    await admitRun(admission)

    /**
     * A cap replaces the exemption and the exemption replaces a cap, on the same row. The gate
     * serves an admission from cache for minutes, so a tightened setting needs it dropped.
     */
    await setOwnLimit(f.memberId, 0)
    resetUsageGateCache()
    await expect(admitRun(admission)).rejects.toMatchObject(refusal)
    await setOwnLimit(f.memberId, 'unlimited')
    await admitRun(admission)

    await setOwnLimit(f.memberId, null)
    resetUsageGateCache()
    await expect(admitRun(admission)).rejects.toMatchObject(refusal)
    expect(vi.mocked(recordAudit).mock.calls.map(([entry]) => entry.metadata)).toMatchObject(
      ['unlimited', 0, 'unlimited', null].map((creditLimit) => ({
        targetUserId: f.memberId,
        creditLimit,
      }))
    )
  })

  it('returns an unlimited member to the default when they are removed and added back', async () => {
    await seed('0.02')
    const admission = await seedAdmission('1')
    await setOwnLimit(f.memberId, 'unlimited')
    await admitRun(admission)

    await leaveAndRejoin()
    resetUsageGateCache()

    expect(await getOrgMemberUsageLimit(f.orgId, f.memberId)).toMatchObject({
      source: 'organization_default',
      limit: 0.02,
    })
    await expect(admitRun(admission)).rejects.toMatchObject({
      statusCode: 402,
      message: expect.stringContaining('Member credit limit'),
    })
  })

  it('keeps a member’s own numeric cap when they are removed and added back', async () => {
    await seed('10')
    await setOwnLimit(f.memberId, 400)

    await leaveAndRejoin()

    expect(await getOrgMemberUsageLimit(f.orgId, f.memberId)).toMatchObject({
      source: 'member',
      limit: 2,
    })
  })

  it.each([
    ['a workspace admin', removeAsWorkspaceAdmin],
    ['the Admin API', removeWithAdminApi],
    ['the person leaving', leaveWorkspace],
    ['the directory', withdrawByDirectory],
  ])(
    'ends an external collaborator’s unlimited setting with their last workspace, removed by %s',
    async (_by, remove) => {
      await seed('1')
      const [first, last] = await seedWorkspaces()
      await grantAccess(first, f.externalId)
      await grantAccess(last, f.externalId)
      await setOwnLimit(f.externalId, 'unlimited')

      await remove(first)
      expect(await externalLimit()).toMatchObject({ source: 'member', limit: null })

      await remove(last)
      await grantAccess(last, f.externalId)
      expect(await externalLimit()).toMatchObject({ source: 'organization_default', limit: 1 })
    }
  )

  it('keeps an external collaborator’s numeric cap when they lose their last workspace', async () => {
    await seed('10')
    const [only] = await seedWorkspaces()
    await grantAccess(only, f.externalId)
    await setOwnLimit(f.externalId, 400)

    await removeAsWorkspaceAdmin(only)

    expect(await externalLimit()).toMatchObject({ source: 'member', limit: 2 })
  })

  it('ends only external collaborators’ unlimited settings when the workspaces are detached', async () => {
    await seed('1')
    const [only] = await seedWorkspaces()
    await grantAccess(only, f.externalId)
    await setOwnLimit(f.externalId, 'unlimited')
    await setOwnLimit(f.memberId, 'unlimited')

    await db.transaction((tx) => detachOrganizationWorkspacesTx(tx, f.orgId))

    expect(await externalLimit()).toMatchObject({ source: 'organization_default' })
    expect(await getOrgMemberUsageLimit(f.orgId, f.memberId)).toMatchObject({ source: 'member' })
  })

  it('refuses a default change by an admin demoted while the change waited', async () => {
    await seed(null)
    const held = createDeferred<number>()
    const release = createDeferred<void>()
    const demotion = db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, f.orgId)
      await tx.update(member).set({ role: 'member' }).where(eq(member.userId, f.ownerId))
      const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      held.resolve(connection.pid)
      await release.promise
    })
    void demotion.catch((error: unknown) => held.reject(error))
    const demotionPid = await held.promise
    const update = updateOrganizationDefaultMemberUsageLimit
      .execute({
        principal: { kind: 'session', userId: f.ownerId, sessionId: `session-${f.ownerId}` },
        input: { organizationId: f.orgId, creditLimit: 400 },
      })
      .then(
        () => ({ error: null }),
        (error: unknown) => ({ error })
      )
    try {
      await waitForSessionBlockedBy(demotionPid)
    } finally {
      release.resolve()
      await demotion
    }

    expect((await update).error).toBeInstanceOf(OrganizationAdminRequiredError)
    const [org] = await db
      .select({ defaultLimit: organization.defaultMemberUsageLimit })
      .from(organization)
      .where(eq(organization.id, f.orgId))
    expect(org.defaultLimit).toBeNull()
  })

  it('admits only as many parallel runs as the default leaves headroom for', async () => {
    await seed('0.02')
    const admission = await seedAdmission('0.01')

    /** Cross-workspace child runs: the admission path that checks limits, then reserves. */
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => admitRun(admission)))

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2)
    const refused = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    )
    expect(refused).toHaveLength(8)
    for (const reason of refused) {
      expect(reason).toBeInstanceOf(WorkflowExecutionAdmissionError)
      expect((reason as Error).message).toBe(
        'Target workspace member usage headroom is currently exhausted'
      )
    }
  })
})
