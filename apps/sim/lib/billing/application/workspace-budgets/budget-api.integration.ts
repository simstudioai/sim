/**
 * The workspace credit budget API against real PostgreSQL and Redis (SIM-1156): who may read and
 * write a budget, which workspaces can have one, what a write records, and that a budget set
 * through the API is the one admission enforces.
 */
import { AuditAction, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import type { OrganizationApiKeyScope } from '@sim/db/organization-api-key-scopes'
import {
  member,
  organization,
  organizationApiKey,
  permissions,
  subscription,
  usageLog,
  user,
  workspace,
  workspaceUsageBudget,
} from '@sim/db/schema'
import { readTestRedisUrl } from '@sim/db/testing/test-infrastructure'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { envFlagsMock, resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { redisConfigMock, redisConfigMockFns } from '@sim/testing/mocks/redis-config.mock'
import { generateId, generateShortId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import Redis from 'ioredis'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { hashApiKey } from '@/lib/api-key/crypto'
import {
  getOrganizationWorkspaceBudget,
  getWorkspaceBudget,
  type SetOrganizationWorkspaceBudgetInput,
  setOrganizationWorkspaceBudget,
} from '@/lib/billing/application/workspace-budgets/use-cases'
import { releaseExecutionSlot } from '@/lib/billing/calculations/usage-reservation'
import { resolveBillingAttribution } from '@/lib/billing/core/attribution'
import { resetUsageGateCache } from '@/lib/billing/core/usage-gate-cache'
import { recordUsage } from '@/lib/billing/core/usage-log'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { OrganizationAdminRequiredError } from '@/lib/core/application/organization-role'
import {
  prepareWorkflowExecutionAdmission,
  WorkflowExecutionAdmissionError,
} from '@/lib/workflows/execution-admission'
import { WORKSPACE_MODE } from '@/lib/workspaces/policy'
import {
  DELETE as clearBudgetRoute,
  GET as getBudgetRoute,
  PUT as setBudgetRoute,
} from '@/app/api/v2/organizations/[organizationId]/workspaces/[workspaceId]/usage-limit/route'

vi.mock('@/lib/core/config/env-flags', () => envFlagsMock)
vi.mock('@/lib/core/config/redis', () => redisConfigMock)
vi.mock('@sim/audit', async (original) => ({
  ...(await original<typeof import('@sim/audit')>()),
  recordAudit: vi.fn(),
}))

const DAY_MS = 86_400_000

function newFixture() {
  return {
    orgId: generateId(),
    otherOrgId: generateId(),
    ownerId: generateId(),
    memberId: generateId(),
    otherOwnerId: generateId(),
    team: generateId(),
    plain: generateId(),
    memberWorkspace: generateId(),
    archived: generateId(),
    foreign: generateId(),
    readKey: `sk-sim-org-${generateShortId(24)}`,
    writeKey: `sk-sim-org-${generateShortId(24)}`,
    otherWriteKey: `sk-sim-org-${generateShortId(24)}`,
  }
}

let f = newFixture()
let redis: Redis
const reservations: string[] = []

function workspaceIds() {
  return [f.team, f.plain, f.memberWorkspace, f.archived, f.foreign]
}

async function seed() {
  const now = new Date()
  await db.insert(user).values(
    [f.ownerId, f.memberId, f.otherOwnerId].map((id) => ({
      id,
      name: `Fixture ${id}`,
      email: `${id}@budget-api.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values(
    [f.orgId, f.otherOrgId].map((id) => ({
      id,
      name: 'Budget API fixture',
      slug: `budget-api-${id}`,
      orgUsageLimit: '1000',
      createdAt: now,
    }))
  )
  await db.insert(member).values([
    { id: generateId(), userId: f.ownerId, organizationId: f.orgId, role: 'owner' },
    { id: generateId(), userId: f.memberId, organizationId: f.orgId, role: 'member' },
    { id: generateId(), userId: f.otherOwnerId, organizationId: f.otherOrgId, role: 'owner' },
  ])
  /** Organization keys authenticate only for an organization on an Enterprise plan. */
  await db.insert(subscription).values(
    [f.orgId, f.otherOrgId].map((referenceId) => ({
      id: generateId(),
      plan: 'enterprise',
      referenceId,
      status: 'active',
      metadata: { workspaces: 'unlimited' },
      periodStart: new Date(now.getTime() - DAY_MS),
      periodEnd: new Date(now.getTime() + 29 * DAY_MS),
    }))
  )
  const teamWorkspace = (id: string, organizationId = f.orgId, ownerId = f.ownerId) => ({
    id,
    name: `Budget ${id}`,
    ownerId,
    organizationId,
    workspaceMode: WORKSPACE_MODE.ORGANIZATION,
    billedAccountUserId: ownerId,
  })
  await insertWorkspaceFixture(db, [
    teamWorkspace(f.team),
    teamWorkspace(f.plain),
    { ...teamWorkspace(f.memberWorkspace), memberUserId: f.memberId },
    { ...teamWorkspace(f.archived), archivedAt: now },
    teamWorkspace(f.foreign, f.otherOrgId, f.otherOwnerId),
  ])
  await db.insert(permissions).values({
    id: generateId(),
    userId: f.memberId,
    entityType: 'workspace',
    entityId: f.team,
    permissionType: 'read',
  })
  const key = (organizationId: string, value: string, scopes: OrganizationApiKeyScope[]) => ({
    id: generateId(),
    organizationId,
    name: `Key ${scopes.join(',')}`,
    keyHash: hashApiKey(value),
    displayKey: 'sk-sim-org-...fixt',
    scopes,
  })
  await db
    .insert(organizationApiKey)
    .values([
      key(f.orgId, f.readKey, ['usage:read']),
      key(f.orgId, f.writeKey, ['usage-limits:write']),
      key(f.otherOrgId, f.otherWriteKey, ['usage-limits:write']),
    ])
}

type Handler = (
  request: NextRequest,
  context: { params: Promise<Record<string, string>> }
) => Promise<Response>

async function call(
  handler: Handler,
  key: string,
  workspaceId: string,
  init: { method?: 'GET' | 'PUT' | 'DELETE'; body?: unknown } = {}
) {
  const headers = new Headers({ 'x-forwarded-for': '127.0.0.1', 'X-API-Key': key })
  if (init.body !== undefined) headers.set('Content-Type', 'application/json')
  const response = await handler(
    new NextRequest(
      `http://localhost/api/v2/organizations/${f.orgId}/workspaces/${workspaceId}/usage-limit`,
      {
        method: init.method ?? 'GET',
        headers,
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }
    ),
    { params: Promise.resolve({ organizationId: f.orgId, workspaceId }) }
  )
  return { status: response.status, body: await response.json() }
}

const getBudget = (key: string, workspaceId = f.team) =>
  call(getBudgetRoute as Handler, key, workspaceId)
const putBudget = (key: string, creditLimit: number, workspaceId = f.team) =>
  call(setBudgetRoute as Handler, key, workspaceId, { method: 'PUT', body: { creditLimit } })
const deleteBudget = (key: string, workspaceId = f.team) =>
  call(clearBudgetRoute as Handler, key, workspaceId, { method: 'DELETE' })

function session(userId: string) {
  return { kind: 'session' as const, userId, sessionId: `session-${userId}` }
}

function setAsSession(userId: string, creditLimit: number) {
  /** The use case's `execute` is typed by its operation's input, which omits the budget itself. */
  const input: SetOrganizationWorkspaceBudgetInput = {
    organizationId: f.orgId,
    workspaceId: f.team,
    creditLimit,
  }
  return setOrganizationWorkspaceBudget.execute({ principal: session(userId), input })
}

async function budgetRow(workspaceId = f.team) {
  const [row] = await db
    .select()
    .from(workspaceUsageBudget)
    .where(eq(workspaceUsageBudget.workspaceId, workspaceId))
  return row
}

function budgetAudits() {
  return vi
    .mocked(recordAudit)
    .mock.calls.map(([params]) => params)
    .filter((params) => params.action === AuditAction.WORKSPACE_USAGE_BUDGET_CHANGED)
}

/** Records spend the way every metered path does, through the ledger writer. */
async function spend(workspaceId: string, cost: number) {
  const snapshot = await resolveBillingAttribution({ actorUserId: f.memberId, workspaceId })
  await recordUsage({
    userId: f.memberId,
    workspaceId,
    billingEntity: { type: 'organization', id: f.orgId },
    billingPeriod: {
      start: new Date(snapshot.billingPeriod.start),
      end: new Date(snapshot.billingPeriod.end),
      ...(snapshot.billingPeriod.source ? { source: snapshot.billingPeriod.source } : {}),
    },
    entries: [
      {
        category: 'model',
        source: 'workflow',
        description: 'budget api test',
        cost,
        eventKey: generateId(),
      },
    ],
  })
}

beforeAll(async () => {
  redis = new Redis(readTestRedisUrl(), { lazyConnect: true, maxRetriesPerRequest: 0 })
  await redis.connect()
})

beforeEach(async () => {
  setEnvFlags({ isHosted: true, isBillingEnabled: true })
  redisConfigMockFns.mockGetRedisClient.mockReturnValue(redis)
  resetUsageGateCache()
  vi.mocked(recordAudit).mockClear()
  f = newFixture()
  await seed()
})

afterEach(async () => {
  await Promise.all(reservations.splice(0).map(releaseExecutionSlot))
  const organizationIds = [f.orgId, f.otherOrgId]
  await db.delete(usageLog).where(inArray(usageLog.billingEntityId, organizationIds))
  await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds()))
  await db
    .delete(organizationApiKey)
    .where(inArray(organizationApiKey.organizationId, organizationIds))
  await db.delete(subscription).where(inArray(subscription.referenceId, organizationIds))
  await db.delete(member).where(inArray(member.organizationId, organizationIds))
  await db.delete(organization).where(inArray(organization.id, organizationIds))
  await db.delete(user).where(inArray(user.id, [f.ownerId, f.memberId, f.otherOwnerId]))
})

afterAll(async () => {
  resetEnvFlagsMock()
  await redis?.quit()
  await db.$client.end()
})

describe('workspace credit budget API on PostgreSQL and Redis', () => {
  it('reads with usage:read and writes only with usage-limits:write', async () => {
    expect(await putBudget(f.readKey, 5000)).toMatchObject({ status: 404 })
    expect(await deleteBudget(f.readKey)).toMatchObject({ status: 404 })
    expect(await getBudget(f.writeKey)).toMatchObject({ status: 404 })
    expect(await budgetRow()).toBeUndefined()

    expect(await putBudget(f.writeKey, 5000)).toMatchObject({
      status: 200,
      body: { data: { creditLimit: 5000, creditsUsed: 0, pendingRequestId: null } },
    })
    expect(await getBudget(f.readKey)).toMatchObject({
      status: 200,
      body: { data: { creditLimit: 5000 } },
    })
  })

  it('answers another organization’s workspace, and another organization’s key, as not found', async () => {
    expect(await putBudget(f.writeKey, 5000, f.foreign)).toMatchObject({ status: 404 })
    expect(await getBudget(f.readKey, f.foreign)).toMatchObject({ status: 404 })
    expect(await putBudget(f.otherWriteKey, 5000)).toMatchObject({ status: 404 })
    expect(await budgetRow(f.foreign)).toBeUndefined()
    expect(await budgetRow()).toBeUndefined()
  })

  it('refuses a budget on a member workspace and treats an archived workspace as missing', async () => {
    expect(await putBudget(f.writeKey, 5000, f.memberWorkspace)).toMatchObject({ status: 409 })
    expect(await putBudget(f.writeKey, 5000, f.archived)).toMatchObject({ status: 404 })
    expect(await budgetRow(f.memberWorkspace)).toBeUndefined()
    expect(await budgetRow(f.archived)).toBeUndefined()
    const read = (workspaceId: string) =>
      getOrganizationWorkspaceBudget.execute({
        principal: session(f.ownerId),
        input: { organizationId: f.orgId, workspaceId },
      })
    expect(await read(f.memberWorkspace)).toMatchObject({ teamWorkspace: false, creditLimit: null })
    expect(await read(f.team)).toMatchObject({ teamWorkspace: true })
  })

  it('refuses a member who is not an organization admin', async () => {
    await expect(setAsSession(f.memberId, 5000)).rejects.toBeInstanceOf(
      OrganizationAdminRequiredError
    )
    expect(await budgetRow()).toBeUndefined()

    await setAsSession(f.ownerId, 5000)
    expect(await budgetRow()).toMatchObject({
      organizationId: f.orgId,
      usageLimit: '25',
      setBy: f.ownerId,
    })
  })

  it('refuses a write by an admin demoted while the write waited', async () => {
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
    const write = setAsSession(f.ownerId, 5000).then(
      () => ({ error: null }),
      (error: unknown) => ({ error })
    )
    try {
      await vi.waitFor(
        async () => {
          const [waiting] = await db.execute<{ pid: number }>(sql`
            SELECT pid FROM pg_stat_activity
            WHERE datname = current_database()
              AND ${demotionPid}::int = ANY(pg_blocking_pids(pid))
          `)
          expect(waiting).toBeDefined()
        },
        { timeout: 5_000, interval: 25 }
      )
    } finally {
      release.resolve()
      await demotion
    }

    expect((await write).error).toBeInstanceOf(OrganizationAdminRequiredError)
    expect(await budgetRow()).toBeUndefined()
  })

  it('sets, replaces and clears a budget, auditing each change once', async () => {
    await putBudget(f.writeKey, 5000)
    const first = await budgetRow()
    await putBudget(f.writeKey, 5000)
    expect((await budgetRow()).updatedAt).toEqual(first.updatedAt)
    await putBudget(f.writeKey, 8000)
    expect(await deleteBudget(f.writeKey)).toMatchObject({
      status: 200,
      body: { data: { creditLimit: null } },
    })
    expect(await deleteBudget(f.writeKey)).toMatchObject({ status: 200 })

    expect(await budgetRow()).toBeUndefined()
    expect(budgetAudits().map((audit) => [audit.resourceId, audit.metadata])).toEqual([
      [f.team, expect.objectContaining({ creditLimit: 5000, previousCreditLimit: null })],
      [f.team, expect.objectContaining({ creditLimit: 8000, previousCreditLimit: 5000 })],
      [f.team, expect.objectContaining({ creditLimit: null, previousCreditLimit: 8000 })],
    ])
  })

  it('reports the usage stamped to the workspace, to admins and to its members', async () => {
    await putBudget(f.writeKey, 5000)
    await spend(f.team, 2)
    await spend(f.plain, 3)

    const { body } = await getBudget(f.readKey)
    expect(body.data).toMatchObject({ creditLimit: 5000, creditsUsed: 400 })
    expect(new Date(body.data.period.start).getTime()).toBeLessThanOrEqual(Date.now())
    expect(new Date(body.data.period.end).getTime()).toBeGreaterThan(Date.now())

    const seen = await getWorkspaceBudget.execute({
      principal: session(f.memberId),
      input: { workspaceId: f.team },
    })
    expect(seen).toMatchObject({ creditLimit: 5000, creditsUsed: 400 })
    await expect(
      getWorkspaceBudget.execute({
        principal: session(f.memberId),
        input: { workspaceId: f.plain },
      })
    ).rejects.toMatchObject({ name: 'NoWorkspaceAccessError' })
  })

  it('reports a budget as exhausted only once unrounded usage reaches it', async () => {
    await putBudget(f.writeKey, 200)
    await spend(f.team, 0.998)

    expect((await getBudget(f.readKey)).body.data).toMatchObject({
      creditLimit: 200,
      creditsUsed: 200,
      exhausted: false,
    })
    await spend(f.team, 0.002)
    expect((await getBudget(f.readKey)).body.data).toMatchObject({ exhausted: true })
  })

  it('refuses a cross-workspace run into a workspace whose API-set budget is spent', async () => {
    expect((await putBudget(f.writeKey, 200)).status).toBe(200)
    await spend(f.team, 1)

    const root = await resolveBillingAttribution({ actorUserId: f.memberId, workspaceId: f.plain })
    const executionId = generateId()
    reservations.push(executionId)
    const admission = prepareWorkflowExecutionAdmission(
      { userId: f.memberId, billingAttribution: root },
      f.team,
      executionId
    )

    await expect(admission).rejects.toBeInstanceOf(WorkflowExecutionAdmissionError)
    await expect(admission).rejects.toMatchObject({
      statusCode: 402,
      message: expect.stringContaining('Workspace credit budget reached'),
    })
  })
})
