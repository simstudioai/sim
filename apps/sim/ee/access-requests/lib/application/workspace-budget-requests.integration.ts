/**
 * Workspace credit budget requests against real PostgreSQL and Redis (SIM-1156): who may file one,
 * one pending request per workspace, filing on an admin's behalf, what a stale preview or another
 * kind's apply field gets, which keys may resolve, the webhook's applied credit limit for both
 * credit kinds, and that approving a request lets a run the budget refused through again.
 */
import { AuditAction, recordAudit } from '@sim/audit'
import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import type { OrganizationApiKeyScope } from '@sim/db/organization-api-key-scopes'
import {
  member,
  organization,
  organizationApiKey,
  organizationMemberUsageLimit,
  organizationWebhookEndpoint,
  organizationWebhookEvent,
  outboxEvent,
  permissionAccessRequest,
  permissions,
  project,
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
import { generateId, generateShortId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import Redis from 'ioredis'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { hashApiKey } from '@/lib/api-key/crypto'
import {
  type UpdateOrganizationMemberUsageLimitInput,
  updateOrganizationMemberUsageLimit,
} from '@/lib/billing/application/member-usage-limits/use-cases'
import {
  getWorkspaceBudget,
  type SetOrganizationWorkspaceBudgetInput,
  setOrganizationWorkspaceBudget,
} from '@/lib/billing/application/workspace-budgets/use-cases'
import { releaseExecutionSlot } from '@/lib/billing/calculations/usage-reservation'
import { resolveBillingAttribution } from '@/lib/billing/core/attribution'
import { resetUsageGateCache } from '@/lib/billing/core/usage-gate-cache'
import { recordUsage } from '@/lib/billing/core/usage-log'
import {
  prepareWorkflowExecutionAdmission,
  WorkflowExecutionAdmissionError,
} from '@/lib/workflows/execution-admission'
import { WORKSPACE_MODE } from '@/lib/workspaces/policy'
import { POST as resolveRoute } from '@/app/api/v2/organizations/[organizationId]/access-requests/[requestId]/resolve/route'
import {
  cancelAccessRequest,
  createAccessRequest,
  discoverAccessRequests,
} from '@/ee/access-requests/lib/application/requests'
import {
  previewAccessRequest,
  resolveAccessRequest,
} from '@/ee/access-requests/lib/application/review'

vi.mock('@/lib/core/config/env-flags', () => envFlagsMock)
vi.mock('@/lib/core/config/redis', () => redisConfigMock)
vi.mock('@sim/audit', async (original) => ({
  ...(await original<typeof import('@sim/audit')>()),
  recordAudit: vi.fn(),
}))

const DAY_MS = 86_400_000
const BUDGET_TARGET = { kind: 'workspace_usage_limit', id: 'workspace' } as const

function newFixture() {
  return {
    orgId: generateId(),
    otherOrgId: generateId(),
    ownerId: generateId(),
    adminId: generateId(),
    otherAdminId: generateId(),
    writerId: generateId(),
    team: generateId(),
    plain: generateId(),
    reviewKey: `sk-sim-org-${generateShortId(24)}`,
    limitsKey: `sk-sim-org-${generateShortId(24)}`,
  }
}

let f = newFixture()
let redis: Redis
const reservations: string[] = []

function people() {
  return [f.ownerId, f.adminId, f.otherAdminId, f.writerId]
}

async function seed() {
  const now = new Date()
  await db.insert(user).values(
    people().map((id) => ({
      id,
      name: `Fixture ${id}`,
      email: `${id}@budget-requests.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values(
    [f.orgId, f.otherOrgId].map((id) => ({
      id,
      name: 'Budget requests fixture',
      slug: `budget-requests-${id}`,
      orgUsageLimit: '1000',
      createdAt: now,
    }))
  )
  await db.insert(member).values([
    { id: generateId(), userId: f.ownerId, organizationId: f.orgId, role: 'owner' },
    { id: generateId(), userId: f.adminId, organizationId: f.orgId, role: 'member' },
    { id: generateId(), userId: f.otherAdminId, organizationId: f.orgId, role: 'member' },
    { id: generateId(), userId: f.writerId, organizationId: f.orgId, role: 'member' },
  ])
  /** Organization keys authenticate only for an organization on an Enterprise plan. */
  await db.insert(subscription).values({
    id: generateId(),
    plan: 'enterprise',
    referenceId: f.orgId,
    status: 'active',
    metadata: { workspaces: 'unlimited' },
    periodStart: new Date(now.getTime() - DAY_MS),
    periodEnd: new Date(now.getTime() + 29 * DAY_MS),
  })
  const teamWorkspace = (id: string, name: string) => ({
    id,
    name,
    ownerId: f.ownerId,
    organizationId: f.orgId,
    workspaceMode: WORKSPACE_MODE.ORGANIZATION,
    billedAccountUserId: f.ownerId,
  })
  await insertWorkspaceFixture(db, [
    teamWorkspace(f.team, 'Budgeted team'),
    teamWorkspace(f.plain, 'Unbudgeted team'),
  ])
  const grant = (userId: string, permissionType: 'admin' | 'write') => ({
    id: generateId(),
    userId,
    entityType: 'workspace' as const,
    entityId: f.team,
    permissionType,
  })
  await db
    .insert(permissions)
    .values([grant(f.adminId, 'admin'), grant(f.otherAdminId, 'admin'), grant(f.writerId, 'write')])
  const key = (id: string, value: string, scopes: OrganizationApiKeyScope[]) => ({
    id,
    organizationId: f.orgId,
    name: `Key ${scopes.join(',')}`,
    keyHash: hashApiKey(value),
    displayKey: 'sk-sim-org-...fixt',
    scopes,
  })
  await db
    .insert(organizationApiKey)
    .values([
      key(generateId(), f.reviewKey, ['access-requests:review']),
      key(generateId(), f.limitsKey, ['usage-limits:write']),
    ])
  await setBudget(200)
}

function session(userId: string): SessionPrincipal {
  return { kind: 'session', userId, sessionId: `session-${userId}` }
}

function setBudget(creditLimit: number) {
  const input: SetOrganizationWorkspaceBudgetInput = {
    organizationId: f.orgId,
    workspaceId: f.team,
    creditLimit,
  }
  return setOrganizationWorkspaceBudget.execute({ principal: session(f.ownerId), input })
}

const workspaceScope = () => ({ kind: 'workspace', workspaceId: f.team }) as const

function fileBudgetRequest(userId: string, requesterUserId?: string) {
  return createAccessRequest.execute({
    principal: session(userId),
    input: {
      scope: workspaceScope(),
      target: BUDGET_TARGET,
      reason: 'The launch needs more runs this month',
      ...(requesterUserId ? { requesterUserId } : {}),
    },
  })
}

function discoverBudget(userId: string) {
  return discoverAccessRequests.execute({
    principal: session(userId),
    input: { ...workspaceScope(), targetKind: 'workspace_usage_limit', limit: 5, offset: 0 },
  })
}

function readBudget() {
  return getWorkspaceBudget.execute({
    principal: session(f.writerId),
    input: { workspaceId: f.team },
  })
}

async function requestStatus(requestId: string) {
  const [row] = await db
    .select({ status: permissionAccessRequest.status })
    .from(permissionAccessRequest)
    .where(eq(permissionAccessRequest.id, requestId))
  return row?.status
}

function preview(requestId: string) {
  return previewAccessRequest.execute({
    principal: session(f.ownerId),
    input: { organizationId: f.orgId, requestId },
  })
}

function apply(requestId: string, decision: Record<string, unknown>) {
  return resolveAccessRequest.execute({
    principal: session(f.ownerId),
    input: {
      organizationId: f.orgId,
      requestId,
      decision: { action: 'apply', expectedFingerprint: '', ...decision },
    },
  })
}

async function resolveOverHttp(key: string, requestId: string, body: Record<string, unknown>) {
  const response = await resolveRoute(
    new NextRequest(
      `http://localhost/api/v2/organizations/${f.orgId}/access-requests/${requestId}/resolve`,
      {
        method: 'POST',
        headers: {
          'x-forwarded-for': '127.0.0.1',
          'X-API-Key': key,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }
    ),
    { params: Promise.resolve({ organizationId: f.orgId, requestId }) }
  )
  return { status: response.status, body: await response.json() }
}

async function budgetCredits() {
  const [row] = await db
    .select({ usageLimit: workspaceUsageBudget.usageLimit })
    .from(workspaceUsageBudget)
    .where(eq(workspaceUsageBudget.workspaceId, f.team))
  return row ? Math.round(Number(row.usageLimit) * 200) : null
}

/** Records spend the way every metered path does, through the ledger writer. */
async function spend(cost: number) {
  const snapshot = await resolveBillingAttribution({
    actorUserId: f.writerId,
    workspaceId: f.team,
  })
  await recordUsage({
    userId: f.writerId,
    workspaceId: f.team,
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
        description: 'budget request test',
        cost,
        eventKey: generateId(),
      },
    ],
  })
}

/** Admits a run into the budgeted workspace, started from another workspace as a child call is. */
async function admitRun() {
  const root = await resolveBillingAttribution({ actorUserId: f.writerId, workspaceId: f.plain })
  const executionId = generateId()
  reservations.push(executionId)
  return prepareWorkflowExecutionAdmission(
    { userId: f.writerId, billingAttribution: root },
    f.team,
    executionId
  )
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
  const requests = await db
    .select({ id: permissionAccessRequest.id })
    .from(permissionAccessRequest)
    .where(eq(permissionAccessRequest.organizationId, f.orgId))
  if (requests.length)
    await db.delete(outboxEvent).where(
      inArray(
        sql`${outboxEvent.payload} ->> 'requestId'`,
        requests.map(({ id }) => id)
      )
    )
  await db
    .delete(permissionAccessRequest)
    .where(eq(permissionAccessRequest.organizationId, f.orgId))
  await db
    .delete(organizationWebhookEvent)
    .where(eq(organizationWebhookEvent.organizationId, f.orgId))
  await db
    .delete(organizationWebhookEndpoint)
    .where(eq(organizationWebhookEndpoint.organizationId, f.orgId))
  await db
    .delete(organizationMemberUsageLimit)
    .where(eq(organizationMemberUsageLimit.organizationId, f.orgId))
  await db.delete(usageLog).where(eq(usageLog.billingEntityId, f.orgId))
  await deleteWorkspaceFixture(db, inArray(workspace.id, [f.team, f.plain]))
  await db.delete(project).where(inArray(project.organizationId, [f.orgId, f.otherOrgId]))
  await db.delete(organizationApiKey).where(eq(organizationApiKey.organizationId, f.orgId))
  await db.delete(subscription).where(eq(subscription.referenceId, f.orgId))
  await db.delete(member).where(eq(member.organizationId, f.orgId))
  await db.delete(organization).where(inArray(organization.id, [f.orgId, f.otherOrgId]))
  await db.delete(user).where(inArray(user.id, people()))
})

afterAll(async () => {
  resetEnvFlagsMock()
  await redis?.quit()
  await db.$client.end()
})

describe('workspace credit budget requests on PostgreSQL and Redis', () => {
  it('lets only a workspace admin discover and file one, and only while the workspace has a budget', async () => {
    const discover = discoverBudget
    expect((await discover(f.adminId)).entries).toMatchObject([
      { target: BUDGET_TARGET, label: 'Workspace credit budget', state: 'requestable' },
    ])
    expect((await discover(f.writerId)).entries).toMatchObject([{ state: 'unavailable' }])
    await expect(fileBudgetRequest(f.writerId)).rejects.toMatchObject({
      code: 'conflict',
      message: 'Your workspace role does not permit this action.',
    })

    await db.delete(workspaceUsageBudget).where(eq(workspaceUsageBudget.workspaceId, f.team))
    expect((await discover(f.adminId)).entries).toMatchObject([{ state: 'allowed' }])
    await expect(fileBudgetRequest(f.adminId)).rejects.toMatchObject({
      code: 'conflict',
      message: 'This workspace has no credit budget to raise.',
    })
    expect(
      await db
        .select()
        .from(permissionAccessRequest)
        .where(eq(permissionAccessRequest.organizationId, f.orgId))
    ).toEqual([])
  })

  it('keeps one pending request per workspace, whichever admin files, and reports it on the budget', async () => {
    const first = await fileBudgetRequest(f.adminId)
    expect((await discoverBudget(f.adminId)).entries).toMatchObject([
      { pendingRequestId: first.request.id, pendingRequestByAnother: false },
    ])
    expect((await discoverBudget(f.otherAdminId)).entries).toMatchObject([
      { pendingRequestId: first.request.id, pendingRequestByAnother: true },
    ])
    expect(first).toMatchObject({
      changed: true,
      request: {
        status: 'pending',
        workspaceId: f.team,
        targetLabel: 'Budgeted team credit budget',
      },
    })
    const second = await fileBudgetRequest(f.otherAdminId)
    expect(second).toMatchObject({ changed: false, request: { id: first.request.id } })
    expect(
      await getWorkspaceBudget.execute({
        principal: session(f.writerId),
        input: { workspaceId: f.team },
      })
    ).toMatchObject({ creditLimit: 200, pendingRequestId: first.request.id })

    await cancelAccessRequest.execute({
      principal: session(f.adminId),
      input: { scope: workspaceScope(), requestId: first.request.id },
    })
    const refiled = await fileBudgetRequest(f.otherAdminId)
    expect(refiled).toMatchObject({ changed: true, request: { status: 'pending' } })
    expect(refiled.request.id).not.toBe(first.request.id)
  })

  it('replaces a pending request whose requester is no longer an admin of the workspace', async () => {
    const stale = await fileBudgetRequest(f.adminId)
    await db
      .update(permissions)
      .set({ permissionType: 'write' })
      .where(and(eq(permissions.userId, f.adminId), eq(permissions.entityId, f.team)))
    expect(await preview(stale.request.id)).toMatchObject({
      canApply: false,
      unavailableReason: 'The requester is no longer an admin of this workspace.',
    })
    expect(await readBudget()).toMatchObject({ pendingRequestId: null })
    expect((await discoverBudget(f.otherAdminId)).entries).toMatchObject([
      { state: 'requestable', pendingRequestId: null, pendingRequestByAnother: false },
    ])
    const fresh = await fileBudgetRequest(f.otherAdminId)
    expect(fresh).toMatchObject({ changed: true, request: { requester: { id: f.otherAdminId } } })
    const [closed] = await db
      .select({ status: permissionAccessRequest.status })
      .from(permissionAccessRequest)
      .where(eq(permissionAccessRequest.id, stale.request.id))
    expect(closed.status).toBe('closed')
  })

  it('leaves an admin’s pending request in place when a non-admin files, for themselves or named by another', async () => {
    const { request } = await fileBudgetRequest(f.adminId)
    await expect(fileBudgetRequest(f.writerId)).rejects.toMatchObject({ code: 'conflict' })
    await expect(fileBudgetRequest(f.ownerId, f.writerId)).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(await requestStatus(request.id)).toBe('pending')
    expect(await readBudget()).toMatchObject({ pendingRequestId: request.id })
  })

  it.each(['archived', 'moved to another organization'] as const)(
    'refuses an apply once the workspace is %s, leaving the budget unchanged',
    async (change) => {
      const { request } = await fileBudgetRequest(f.adminId)
      const before = await preview(request.id)
      if (change === 'archived') {
        await db.update(workspace).set({ archivedAt: new Date() }).where(eq(workspace.id, f.team))
      } else {
        /** A workspace's project belongs to its organization, so a move takes one of the new one's. */
        const projectId = generateId()
        await db.insert(project).values({
          id: projectId,
          name: 'Moved project',
          ownerId: f.ownerId,
          organizationId: f.otherOrgId,
        })
        await db
          .update(workspace)
          .set({ organizationId: f.otherOrgId, projectId })
          .where(eq(workspace.id, f.team))
      }
      await expect(
        apply(request.id, {
          expectedFingerprint: before.fingerprint,
          newWorkspaceLimitCredits: 500,
        })
      ).rejects.toMatchObject({ code: 'conflict' })
      expect(await budgetCredits()).toBe(200)
      expect(await requestStatus(request.id)).toBe('pending')
    }
  )

  it('files on behalf of a workspace admin, and refuses naming someone who is not one', async () => {
    const filed = await fileBudgetRequest(f.ownerId, f.adminId)
    expect(filed.request).toMatchObject({
      requester: { id: f.adminId },
      filedBy: { kind: 'user', id: f.ownerId },
    })
    await cancelAccessRequest.execute({
      principal: session(f.ownerId),
      input: { scope: workspaceScope(), requestId: filed.request.id },
    })
    await expect(fileBudgetRequest(f.ownerId, f.writerId)).rejects.toMatchObject({
      code: 'conflict',
      message: 'The member cannot request this item',
    })
  })

  it('refuses an apply against a preview taken before the budget changed', async () => {
    const { request } = await fileBudgetRequest(f.adminId)
    const before = await preview(request.id)
    expect(before).toMatchObject({
      canApply: true,
      resolutionKind: 'workspace_usage_limit',
      workspaceBudget: {
        workspace: { id: f.team, name: 'Budgeted team' },
        currentLimitCredits: 200,
        appliedLimitCredits: null,
      },
    })
    await setBudget(300)
    await expect(
      apply(request.id, { expectedFingerprint: before.fingerprint, newWorkspaceLimitCredits: 500 })
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(await budgetCredits()).toBe(300)

    const after = await preview(request.id)
    await expect(
      apply(request.id, { expectedFingerprint: after.fingerprint, newWorkspaceLimitCredits: 300 })
    ).rejects.toMatchObject({ code: 'validation' })
    expect(
      await apply(request.id, {
        expectedFingerprint: after.fingerprint,
        newWorkspaceLimitCredits: 500,
      })
    ).toMatchObject({ changed: true, request: { status: 'fulfilled' } })
    expect(await budgetCredits()).toBe(500)
    expect(await preview(request.id)).toMatchObject({
      canApply: false,
      workspaceBudget: { currentLimitCredits: 300, appliedLimitCredits: 500 },
    })
    const audits = vi
      .mocked(recordAudit)
      .mock.calls.map(([params]) => params)
      .filter((params) => params.action === AuditAction.WORKSPACE_USAGE_BUDGET_CHANGED)
    expect(audits.at(-1)).toMatchObject({
      resourceId: f.team,
      metadata: { requestId: request.id, creditLimit: 500, previousCreditLimit: 300 },
    })
  })

  it('cannot apply once the budget is removed', async () => {
    const { request } = await fileBudgetRequest(f.adminId)
    await db.delete(workspaceUsageBudget).where(eq(workspaceUsageBudget.workspaceId, f.team))
    const current = await preview(request.id)
    expect(current).toMatchObject({
      canApply: false,
      unavailableReason: 'The workspace no longer has a credit budget.',
      workspaceBudget: { currentLimitCredits: null },
    })
    await expect(
      apply(request.id, { expectedFingerprint: current.fingerprint, newWorkspaceLimitCredits: 500 })
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(await budgetCredits()).toBeNull()
  })

  it('refuses another kind’s apply field with a 400, for both credit kinds', async () => {
    const { request } = await fileBudgetRequest(f.adminId)
    const { fingerprint } = await preview(request.id)
    expect(
      await resolveOverHttp(f.reviewKey, request.id, {
        action: 'apply',
        expectedFingerprint: fingerprint,
        newWorkspaceLimitCredits: 500,
        newLimitCredits: 500,
      })
    ).toMatchObject({ status: 400 })
    expect(await budgetCredits()).toBe(200)

    await db.insert(organizationMemberUsageLimit).values({
      id: generateId(),
      organizationId: f.orgId,
      userId: f.writerId,
      usageLimit: '10',
    })
    const memberRequest = await createAccessRequest.execute({
      principal: session(f.writerId),
      input: {
        scope: { kind: 'organization', organizationId: f.orgId },
        target: { kind: 'usage_limit', id: 'member' },
      },
    })
    const memberPreview = await preview(memberRequest.request.id)
    expect(
      await resolveOverHttp(f.reviewKey, memberRequest.request.id, {
        action: 'apply',
        expectedFingerprint: memberPreview.fingerprint,
        newLimitCredits: 5000,
        newWorkspaceLimitCredits: 5000,
      })
    ).toMatchObject({ status: 400 })
    const [cap] = await db
      .select({ usageLimit: organizationMemberUsageLimit.usageLimit })
      .from(organizationMemberUsageLimit)
      .where(eq(organizationMemberUsageLimit.userId, f.writerId))
    expect(cap.usageLimit).toBe('10')
    expect(await budgetCredits()).toBe(200)
  })

  it('cannot apply a pending member limit request once the member is unlimited', async () => {
    await db
      .update(organization)
      .set({ defaultMemberUsageLimit: '1' })
      .where(eq(organization.id, f.orgId))
    const fileMemberRequest = () =>
      createAccessRequest.execute({
        principal: session(f.writerId),
        input: {
          scope: { kind: 'organization', organizationId: f.orgId },
          target: { kind: 'usage_limit', id: 'member' },
        },
      })
    const { request } = await fileMemberRequest()
    const before = await preview(request.id)
    const input: UpdateOrganizationMemberUsageLimitInput = {
      organizationId: f.orgId,
      userId: f.writerId,
      creditLimit: 'unlimited',
    }
    await updateOrganizationMemberUsageLimit.execute({ principal: session(f.ownerId), input })

    expect(await requestStatus(request.id)).toBe('pending')
    const current = await preview(request.id)
    expect(current).toMatchObject({ canApply: false, currentLimitCredits: null })
    for (const { fingerprint } of [before, current])
      await expect(
        apply(request.id, { expectedFingerprint: fingerprint, newLimitCredits: 5000 })
      ).rejects.toMatchObject({ code: 'conflict' })
    expect(
      await db
        .select({ usageLimit: organizationMemberUsageLimit.usageLimit })
        .from(organizationMemberUsageLimit)
        .where(eq(organizationMemberUsageLimit.userId, f.writerId))
    ).toEqual([{ usageLimit: null }])

    expect((await fileMemberRequest()).request).toMatchObject({ id: request.id, status: 'closed' })
  })

  it('resolves with the scope the member kind needs: access-requests:review, not usage-limits:write', async () => {
    const { request } = await fileBudgetRequest(f.adminId)
    const { fingerprint } = await preview(request.id)
    const body = {
      action: 'apply',
      expectedFingerprint: fingerprint,
      newWorkspaceLimitCredits: 400,
    }
    expect(await resolveOverHttp(f.limitsKey, request.id, body)).toMatchObject({ status: 404 })
    expect(await budgetCredits()).toBe(200)
    expect(await resolveOverHttp(f.reviewKey, request.id, body)).toMatchObject({
      status: 200,
      body: { data: { status: 'fulfilled', decidedBy: { kind: 'organization_api_key' } } },
    })
    expect(await budgetCredits()).toBe(400)
  })

  it('sends appliedCreditLimit on access_request.resolved for both credit kinds', async () => {
    await db.insert(organizationWebhookEndpoint).values({
      id: generateId(),
      organizationId: f.orgId,
      url: 'https://hooks.example.test/sim',
      eventTypes: ['access_request.resolved'],
      encryptedSecret: 'unused',
    })
    await db.insert(organizationMemberUsageLimit).values({
      id: generateId(),
      organizationId: f.orgId,
      userId: f.writerId,
      usageLimit: '10',
    })
    const budgetRequest = await fileBudgetRequest(f.adminId)
    await apply(budgetRequest.request.id, {
      expectedFingerprint: (await preview(budgetRequest.request.id)).fingerprint,
      newWorkspaceLimitCredits: 450,
    })
    const memberRequest = await createAccessRequest.execute({
      principal: session(f.writerId),
      input: {
        scope: { kind: 'organization', organizationId: f.orgId },
        target: { kind: 'usage_limit', id: 'member' },
      },
    })
    await apply(memberRequest.request.id, {
      expectedFingerprint: (await preview(memberRequest.request.id)).fingerprint,
      newLimitCredits: 3000,
    })
    const declined = await fileBudgetRequest(f.adminId)
    await resolveAccessRequest.execute({
      principal: session(f.ownerId),
      input: {
        organizationId: f.orgId,
        requestId: declined.request.id,
        decision: { action: 'decline', reason: 'Not this month' },
      },
    })

    const events = await db
      .select({ payload: organizationWebhookEvent.payload })
      .from(organizationWebhookEvent)
      .where(eq(organizationWebhookEvent.organizationId, f.orgId))
    const applied = Object.fromEntries(
      events.map(({ payload }) => {
        const { accessRequest } = (
          payload as { data: { accessRequest: { id: string; appliedCreditLimit: unknown } } }
        ).data
        return [accessRequest.id, accessRequest.appliedCreditLimit]
      })
    )
    expect(applied).toEqual({
      [budgetRequest.request.id]: 450,
      [memberRequest.request.id]: 3000,
      [declined.request.id]: null,
    })
  })

  it('lets a run the budget refused through once a request raises it', async () => {
    await spend(1)
    await expect(admitRun()).rejects.toBeInstanceOf(WorkflowExecutionAdmissionError)
    await expect(admitRun()).rejects.toMatchObject({
      statusCode: 402,
      message: expect.stringContaining('Workspace credit budget reached'),
    })

    const { request } = await fileBudgetRequest(f.adminId)
    await apply(request.id, {
      expectedFingerprint: (await preview(request.id)).fingerprint,
      newWorkspaceLimitCredits: 400,
    })
    /** A refusal stays cached for the gate TTL in each process, as after any budget write. */
    resetUsageGateCache()
    await expect(admitRun()).resolves.toBeDefined()
  })
})
