import type { SessionPrincipal } from '@sim/auth/principal'
import { auditMock } from '@sim/testing/mocks/audit.mock'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isHosted: true,
  isBillingEnabled: true,
}))
/** Post-commit integrations of joins and removals are outside this suite. */
vi.mock('@/lib/auth/session-policy', () => ({ applySessionPolicyToNewMember: vi.fn() }))
vi.mock('@/lib/billing/core/usage', () => ({
  createUserStatsIfMissing: vi.fn(),
  syncUsageLimitsFromSubscription: vi.fn(),
}))
vi.mock('@/lib/posthog/server', () => ({ captureServerEvent: vi.fn() }))

/** Far in the past, so no other suite's schedule is due at this instant. */
const OCCURRENCE = new Date('1999-01-01T00:00:00.000Z')
const DAY_MS = 24 * 60 * 60 * 1000
/** The organization's retired workspaces, as the Workspaces page's Retired group lists them. */
const RETIRED_LIST = {
  status: 'retired',
  sortBy: 'retiredAt',
  sortOrder: 'asc',
  limit: 50,
} as const

async function loadRuntime() {
  const [
    { db },
    schema,
    drizzle,
    membership,
    provision,
    retired,
    { claimDueWorkflowSchedules },
    { fetchActiveWebhooks },
    { resolveEffectiveWorkspacePermission },
    { authorizeWorkspaceOperation },
    { defineWorkspaceOperation },
    { preprocessExecution },
    { archiveWorkspace },
    { removeWorkspaceMember },
    { detachOrganizationWorkspaces },
    { listOrganizationWorkspaces },
  ] = await Promise.all([
    import('@sim/db'),
    import('@sim/db/schema'),
    import('drizzle-orm'),
    import('@/lib/billing/organizations/membership'),
    import('@/lib/workspaces/member-workspaces/provision'),
    import('@/lib/workspaces/member-workspaces/retired'),
    import('@/lib/workflows/schedules/claim'),
    import('@/lib/webhooks/polling/utils'),
    import('@sim/platform-authz/workspace'),
    import('@/lib/core/application/workspace-authorization'),
    import('@/lib/core/application/workspace-operation'),
    import('@/lib/execution/preprocessing'),
    import('@/lib/workspaces/lifecycle'),
    import('@/lib/workspaces/application/remove-member'),
    import('@/lib/workspaces/organization-workspaces'),
    import('@/lib/organizations/application/reads'),
  ])
  // permission-group-exempt: a test-only operation that exercises the retired-workspace gate
  const writeOperation = defineWorkspaceOperation({
    id: 'retired_workspace_suite.write',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    capability: 'none',
    principalKinds: ['session', 'workspace_api_key'],
  })
  // permission-group-exempt: a test-only operation that exercises the retired-workspace gate
  const readOperation = defineWorkspaceOperation({
    id: 'retired_workspace_suite.read',
    minimumRole: 'read',
    workspaceApiKey: 'allow',
    capability: 'none',
    principalKinds: ['session', 'workspace_api_key'],
  })
  return {
    db,
    schema,
    ...drizzle,
    ...membership,
    ...provision,
    ...retired,
    claimDueWorkflowSchedules,
    fetchActiveWebhooks,
    resolveEffectiveWorkspacePermission,
    authorizeWorkspaceOperation,
    writeOperation,
    readOperation,
    removeWorkspaceMember,
    detachOrganizationWorkspaces,
    listOrganizationWorkspaces,
    preprocessExecution,
    archiveWorkspace,
  }
}

describe('retired member workspaces in PostgreSQL', () => {
  let rt: Awaited<ReturnType<typeof loadRuntime>>
  let organizationId: string
  let ownerId: string
  let leaverId: string
  let collaboratorId: string
  let recipientId: string
  let workspaceId: string
  let workflowId: string
  let scheduleId: string
  let webhookPath: string
  let provider: string
  const userIds: string[] = []

  beforeAll(async () => {
    rt = await loadRuntime()
  }, 30_000)

  function ownerSession(): SessionPrincipal {
    return { kind: 'session', userId: ownerId, sessionId: generateId() }
  }

  async function insertUsers(count: number): Promise<string[]> {
    const ids = Array.from({ length: count }, () => generateId())
    userIds.push(...ids)
    const now = new Date()
    await rt.db.insert(rt.schema.user).values(
      ids.map((id) => ({
        id,
        name: `Lee ${id}`,
        email: `${id}@retired-workspaces.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await rt.db
      .insert(rt.schema.userStats)
      .values(ids.map((id) => ({ id: generateId(), userId: id, billingBlocked: false })))
    return ids
  }

  async function readWorkspace() {
    const [row] = await rt.db
      .select()
      .from(rt.schema.workspace)
      .where(rt.eq(rt.schema.workspace.id, workspaceId))
    return row
  }

  async function workflowOwner() {
    const [row] = await rt.db
      .select({ userId: rt.schema.workflow.userId })
      .from(rt.schema.workflow)
      .where(rt.eq(rt.schema.workflow.id, workflowId))
    return row.userId
  }

  async function removeLeaver() {
    const [membership] = await rt.db
      .select({ id: rt.schema.member.id })
      .from(rt.schema.member)
      .where(
        rt.and(
          rt.eq(rt.schema.member.userId, leaverId),
          rt.eq(rt.schema.member.organizationId, organizationId)
        )
      )
    const removed = await rt.removeUserFromOrganization({
      userId: leaverId,
      organizationId,
      memberId: membership.id,
      skipBillingLogic: true,
      actor: { type: 'system', name: 'Test' },
    })
    expect(removed.success).toBe(true)
  }

  async function claimableScheduleIds() {
    const claimed = await rt.claimDueWorkflowSchedules(new Date(OCCURRENCE.getTime() + 60_000), 50)
    /** Reset the claim so the next check sees the schedule due again. */
    await rt.db
      .update(rt.schema.workflowSchedule)
      .set({ lastQueuedAt: null })
      .where(rt.eq(rt.schema.workflowSchedule.id, scheduleId))
    return claimed.map((row) => row.id)
  }

  beforeEach(async () => {
    vi.stubEnv('DB_TX_TRIPWIRE', 'throw')
    const { db, schema } = rt
    organizationId = generateId()
    ;[ownerId, leaverId, collaboratorId, recipientId] = await insertUsers(4)
    const now = new Date()
    await db.insert(schema.organization).values({
      id: organizationId,
      name: 'Retired workspaces test',
      slug: organizationId,
      memberWorkspacesEnabled: true,
      createdAt: now,
    })
    await db.insert(schema.member).values([
      { id: generateId(), userId: ownerId, organizationId, role: 'owner' },
      { id: generateId(), userId: leaverId, organizationId, role: 'member' },
      { id: generateId(), userId: collaboratorId, organizationId, role: 'member' },
      { id: generateId(), userId: recipientId, organizationId, role: 'member' },
    ])
    await db.insert(schema.subscription).values({
      id: generateId(),
      plan: 'enterprise',
      referenceId: organizationId,
      status: 'active',
      seats: 100,
      metadata: { plan: 'enterprise', referenceId: organizationId, seats: 100, monthlyPrice: 100 },
      periodStart: now,
      periodEnd: new Date(now.getTime() + DAY_MS),
    })

    expect(await rt.ensureMemberWorkspace({ organizationId, userId: leaverId })).toBe('created')
    const [created] = await db
      .select({ id: schema.workspace.id })
      .from(schema.workspace)
      .where(rt.eq(schema.workspace.memberUserId, leaverId))
    workspaceId = created.id
    await db.insert(schema.permissions).values({
      id: generateId(),
      userId: collaboratorId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'write',
      createdAt: now,
      updatedAt: now,
    })

    workflowId = generateId()
    const versionId = generateId()
    scheduleId = generateId()
    webhookPath = `retired-${generateId()}`
    provider = `retired-suite-${generateId()}`
    await db.insert(schema.workflow).values({
      id: workflowId,
      workspaceId,
      userId: leaverId,
      name: 'Retired suite workflow',
      isDeployed: true,
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(schema.workflowDeploymentVersion).values({
      id: versionId,
      workflowId,
      version: 1,
      isActive: true,
      state: { blocks: {}, edges: [], loops: {}, parallels: {} },
    })
    await db.insert(schema.workflowSchedule).values({
      id: scheduleId,
      workflowId,
      deploymentVersionId: versionId,
      blockId: scheduleId,
      triggerType: 'schedule',
      cronExpression: '*/5 * * * *',
      timezone: 'UTC',
      status: 'active',
      failedCount: 0,
      nextRunAt: OCCURRENCE,
      createdAt: OCCURRENCE,
      updatedAt: OCCURRENCE,
    })
    await db.insert(schema.webhook).values({
      id: generateId(),
      workflowId,
      blockId: 'trigger',
      path: webhookPath,
      provider,
      providerConfig: {},
      deploymentVersionId: versionId,
    })
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    const { db, schema, eq, inArray, or } = rt
    const workspaces = await db
      .select({ id: schema.workspace.id, projectId: schema.workspace.projectId })
      .from(schema.workspace)
      .where(
        or(
          eq(schema.workspace.organizationId, organizationId),
          inArray(schema.workspace.ownerId, userIds)
        )
      )
    if (workspaces.length > 0) {
      await db.delete(schema.workspace).where(
        inArray(
          schema.workspace.id,
          workspaces.map((row) => row.id)
        )
      )
      await db.delete(schema.project).where(
        inArray(
          schema.project.id,
          workspaces.map((row) => row.projectId)
        )
      )
    }
    await db
      .delete(schema.outboxEvent)
      .where(rt.sql`${schema.outboxEvent.payload}->>'organizationId' = ${organizationId}`)
    await db.delete(schema.subscription).where(eq(schema.subscription.referenceId, organizationId))
    await db.delete(schema.organization).where(eq(schema.organization.id, organizationId))
    await db.delete(schema.user).where(inArray(schema.user.id, userIds.splice(0)))
  })

  it('retires a departed member’s workspace instead of handing it over', async () => {
    await removeLeaver()

    const retired = await readWorkspace()
    expect(retired.retiredAt).toBeInstanceOf(Date)
    expect(retired.memberUserId).toBe(leaverId)
    expect(retired.archivedAt).toBeNull()
    /** The owner anchors its lifecycle but gets no explicit grant: their role reaches it. */
    expect(retired.ownerId).toBe(ownerId)
    const grants = await rt.db
      .select({ userId: rt.schema.permissions.userId })
      .from(rt.schema.permissions)
      .where(rt.eq(rt.schema.permissions.entityId, workspaceId))
    expect(grants.map((grant) => grant.userId)).toEqual([collaboratorId])
    /** Nothing is handed over while it is only retired, so a restore is exact. */
    expect(await workflowOwner()).toBe(leaverId)
  })

  it('runs nothing in a retired workspace and resumes everything on restore', async () => {
    expect(await claimableScheduleIds()).toContain(scheduleId)
    expect((await rt.fetchActiveWebhooks(provider)).map((row) => row.workflow.id)).toEqual([
      workflowId,
    ])

    await removeLeaver()

    expect(await claimableScheduleIds()).not.toContain(scheduleId)
    expect(await rt.fetchActiveWebhooks(provider)).toEqual([])
    const refused = await rt.preprocessExecution({
      workflowId,
      userId: 'unknown',
      triggerType: 'schedule',
      executionId: generateId(),
      requestId: generateId(),
      checkRateLimit: false,
      checkDeployment: true,
      executionType: 'async',
    })
    expect(refused.success).toBe(false)
    if (!refused.success) {
      expect(refused.error).toMatchObject({ code: 'WORKSPACE_RETIRED', workflowState: 'retired' })
    }
    const rejoined = await rt.ensureUserInOrganization({
      userId: leaverId,
      organizationId,
      role: 'member',
      actor: { type: 'system', name: 'Test' },
    })
    expect(rejoined.success).toBe(true)
    expect(await rt.ensureMemberWorkspace({ organizationId, userId: leaverId })).toBe('restored')

    const restored = await readWorkspace()
    expect(restored).toMatchObject({ retiredAt: null, memberUserId: leaverId, ownerId: leaverId })
    expect(await workflowOwner()).toBe(leaverId)
    expect(
      await rt.resolveEffectiveWorkspacePermission(leaverId, workspaceId, organizationId)
    ).toBe('admin')
    expect(await claimableScheduleIds()).toContain(scheduleId)
    expect((await rt.fetchActiveWebhooks(provider)).map((row) => row.workflow.id)).toEqual([
      workflowId,
    ])
  })

  it('makes a retired workspace read-only for everyone, admins and keys included', async () => {
    await removeLeaver()
    const context = {
      workspaceId,
      workspaceOrganizationId: organizationId,
      allowPersonalApiKeys: true,
    }

    expect(
      await rt.resolveEffectiveWorkspacePermission(collaboratorId, workspaceId, organizationId)
    ).toBe('read')
    expect(await rt.resolveEffectiveWorkspacePermission(ownerId, workspaceId, organizationId)).toBe(
      'read'
    )
    await expect(
      rt.authorizeWorkspaceOperation(
        { kind: 'session', userId: collaboratorId, sessionId: generateId() },
        rt.writeOperation,
        context
      )
    ).rejects.toMatchObject({ detailCode: 'WORKSPACE_RETIRED' })
    await expect(
      rt.authorizeWorkspaceOperation(
        { kind: 'workspace_api_key', workspaceId, keyId: generateId(), access: 'write' },
        rt.writeOperation,
        context
      )
    ).rejects.toMatchObject({ detailCode: 'WORKSPACE_RETIRED' })
    /** Reading still works. */
    await expect(
      rt.authorizeWorkspaceOperation(
        { kind: 'session', userId: collaboratorId, sessionId: generateId() },
        rt.readOperation,
        context
      )
    ).resolves.toBeUndefined()
    /** Someone with no access learns nothing about the workspace's state. */
    await expect(
      rt.authorizeWorkspaceOperation(
        { kind: 'session', userId: generateId(), sessionId: generateId() },
        rt.writeOperation,
        context
      )
    ).rejects.not.toMatchObject({ detailCode: 'WORKSPACE_RETIRED' })
  })

  it('lets an admin still take a collaborator’s access away in a retired workspace', async () => {
    await removeLeaver()
    await rt.removeWorkspaceMember.execute({
      principal: ownerSession(),
      input: { workspaceId, userId: collaboratorId },
    })
    expect(
      await rt.resolveEffectiveWorkspacePermission(collaboratorId, workspaceId, organizationId)
    ).toBeNull()
  })

  it('keeps one organization’s admins away from another’s retired workspaces', async () => {
    await removeLeaver()
    const [otherAdminId] = await insertUsers(1)
    const otherOrganizationId = generateId()
    await rt.db.insert(rt.schema.organization).values({
      id: otherOrganizationId,
      name: 'Other organization',
      slug: otherOrganizationId,
      createdAt: new Date(),
    })
    await rt.db.insert(rt.schema.member).values({
      id: generateId(),
      userId: otherAdminId,
      organizationId: otherOrganizationId,
      role: 'owner',
    })
    const otherAdmin: SessionPrincipal = {
      kind: 'session',
      userId: otherAdminId,
      sessionId: generateId(),
    }
    try {
      expect(
        await rt.listOrganizationWorkspaces.execute({
          principal: otherAdmin,
          input: { organizationId: otherOrganizationId, ...RETIRED_LIST },
        })
      ).toEqual({ data: [], nextCursorKeys: null })
      await expect(
        rt.deleteRetiredWorkspace.execute({
          principal: otherAdmin,
          input: { organizationId: otherOrganizationId, workspaceId },
        })
      ).rejects.toMatchObject({ code: 'not_found' })
      /** A non-member is told the organization does not exist. */
      await expect(
        rt.listOrganizationWorkspaces.execute({
          principal: otherAdmin,
          input: { organizationId, ...RETIRED_LIST },
        })
      ).rejects.toMatchObject({ code: 'not_found' })
    } finally {
      await rt.db
        .delete(rt.schema.organization)
        .where(rt.eq(rt.schema.organization.id, otherOrganizationId))
    }
  })

  it('lets an organization admin list, transfer and delete retired workspaces', async () => {
    await removeLeaver()

    const listed = await rt.listOrganizationWorkspaces.execute({
      principal: ownerSession(),
      input: { organizationId, ...RETIRED_LIST },
    })
    expect(listed.data).toEqual([
      expect.objectContaining({
        id: workspaceId,
        member: expect.objectContaining({ userId: leaverId }),
      }),
    ])

    await expect(
      rt.transferRetiredWorkspace.execute({
        principal: ownerSession(),
        input: { organizationId, workspaceId, userId: generateId() },
      })
    ).rejects.toMatchObject({ code: 'validation' })

    await rt.transferRetiredWorkspace.execute({
      principal: ownerSession(),
      input: { organizationId, workspaceId, userId: recipientId },
    })
    const transferred = await readWorkspace()
    expect(transferred).toMatchObject({ retiredAt: null, memberUserId: null, ownerId: recipientId })
    /** Handed to someone else, the departed member's resources are handed over now. */
    expect(await workflowOwner()).toBe(ownerId)
    expect(
      await rt.resolveEffectiveWorkspacePermission(recipientId, workspaceId, organizationId)
    ).toBe('admin')
    expect(await claimableScheduleIds()).toContain(scheduleId)

    /** No longer retired, so it is no longer the retired-workspace delete's to remove. */
    await expect(
      rt.deleteRetiredWorkspace.execute({
        principal: ownerSession(),
        input: { organizationId, workspaceId },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('deletes a retired workspace on request, and refuses members who are not admins', async () => {
    await removeLeaver()

    await expect(
      rt.deleteRetiredWorkspace.execute({
        principal: { kind: 'session', userId: recipientId, sessionId: generateId() },
        input: { organizationId, workspaceId },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })

    await rt.deleteRetiredWorkspace.execute({
      principal: ownerSession(),
      input: { organizationId, workspaceId },
    })
    expect((await readWorkspace()).archivedAt).toBeInstanceOf(Date)
  })

  it('archives retired workspaces past the retention window, and never one restored meanwhile', async () => {
    await removeLeaver()
    await rt.db
      .update(rt.schema.workspace)
      .set({ retiredAt: new Date(Date.now() - 10 * DAY_MS) })
      .where(rt.eq(rt.schema.workspace.id, workspaceId))
    await rt.archiveExpiredRetiredWorkspaces()
    expect((await readWorkspace()).archivedAt).toBeNull()

    /** A restore that lands after the sweep read the row wins over the archive. */
    await rt.db
      .update(rt.schema.workspace)
      .set({ retiredAt: null })
      .where(rt.eq(rt.schema.workspace.id, workspaceId))
    expect(
      await rt.archiveWorkspace(workspaceId, { requestId: generateId(), retiredBefore: new Date() })
    ).toMatchObject({ archived: false })

    await rt.db
      .update(rt.schema.workspace)
      .set({ retiredAt: new Date(Date.now() - 91 * DAY_MS) })
      .where(rt.eq(rt.schema.workspace.id, workspaceId))
    const swept = await rt.archiveExpiredRetiredWorkspaces()
    expect(swept.failed).toBe(0)
    expect((await readWorkspace()).archivedAt).toBeInstanceOf(Date)
  })

  it('restores a returning member even after member workspaces were turned off', async () => {
    await removeLeaver()
    await rt.db
      .update(rt.schema.organization)
      .set({ memberWorkspacesEnabled: false })
      .where(rt.eq(rt.schema.organization.id, organizationId))

    await rt.ensureUserInOrganization({
      userId: leaverId,
      organizationId,
      role: 'member',
      actor: { type: 'system', name: 'Test' },
    })
    const events = await rt.db
      .select({ payload: rt.schema.outboxEvent.payload })
      .from(rt.schema.outboxEvent)
      .where(rt.eq(rt.schema.outboxEvent.eventType, 'workspaces.member-workspace.ensure'))
    expect(events.some((event) => (event.payload as { userId?: string }).userId === leaverId)).toBe(
      true
    )
    expect(await rt.ensureMemberWorkspace({ organizationId, userId: leaverId })).toBe('restored')
    expect((await readWorkspace()).retiredAt).toBeNull()
  })

  it('hands over what a departed member left when a detach ends the retirement', async () => {
    await removeLeaver()
    expect(await workflowOwner()).toBe(leaverId)

    await rt.detachOrganizationWorkspaces(organizationId)

    expect(await readWorkspace()).toMatchObject({
      organizationId: null,
      retiredAt: null,
      memberUserId: null,
    })
    expect(await workflowOwner()).toBe(ownerId)
  })

  it('moves a retired workspace’s anchor, not a grant, to a new organization owner', async () => {
    await removeLeaver()
    const result = await rt.transferOrganizationOwnership({
      organizationId,
      currentOwnerUserId: ownerId,
      newOwnerUserId: recipientId,
    })
    expect(result.success).toBe(true)

    expect((await readWorkspace()).ownerId).toBe(recipientId)
    const recipientGrant = await rt.db
      .select({ id: rt.schema.permissions.id })
      .from(rt.schema.permissions)
      .where(
        rt.and(
          rt.eq(rt.schema.permissions.userId, recipientId),
          rt.eq(rt.schema.permissions.entityId, workspaceId)
        )
      )
    expect(recipientGrant).toHaveLength(0)
  })
})
