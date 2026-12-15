import type { AdminPrincipal } from '@sim/auth/principal'
import { auditMock } from '@sim/testing/mocks/audit.mock'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/audit', () => auditMock)
/** Billing on: plain members of a paid organization may not create organization workspaces. */
vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isHosted: true,
  isBillingEnabled: true,
}))
/** Post-commit integrations of the join are outside this suite. */
vi.mock('@/lib/auth/session-policy', () => ({ applySessionPolicyToNewMember: vi.fn() }))
vi.mock('@/lib/billing/core/usage', () => ({
  createUserStatsIfMissing: vi.fn(),
  syncUsageLimitsFromSubscription: vi.fn(),
}))
vi.mock('@/lib/posthog/server', () => ({ captureServerEvent: vi.fn() }))

/** Members whose creation fails, to show one failure does not hold up the rest of a backfill. */
const { failingUserIds } = vi.hoisted(() => ({ failingUserIds: new Set<string>() }))
vi.mock('@/lib/workspaces/create', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/workspaces/create')>()
  return {
    ...actual,
    createWorkspaceInTransaction: (
      ...args: Parameters<typeof actual.createWorkspaceInTransaction>
    ) =>
      failingUserIds.has(args[1].userId)
        ? Promise.reject(new Error('Injected creation failure'))
        : actual.createWorkspaceInTransaction(...args),
  }
})

async function loadRuntime() {
  const [
    { db },
    schema,
    { and, eq, inArray, isNull, or },
    { ensureUserInOrganization, transferOrganizationOwnership, removeUserFromOrganization },
    { ensureMemberWorkspace, ensureViewerMemberWorkspace },
    { memberWorkspaceOutboxHandlers },
    events,
    { processOutboxEventById },
    { listWorkspacesForViewer },
    { updateAdminOrganizationMemberWorkspaces },
    { detachOrganizationWorkspaces },
  ] = await Promise.all([
    import('@sim/db'),
    import('@sim/db/schema'),
    import('drizzle-orm'),
    import('@/lib/billing/organizations/membership'),
    import('@/lib/workspaces/member-workspaces/provision'),
    import('@/lib/workspaces/member-workspaces/outbox'),
    import('@/lib/workspaces/member-workspaces/events'),
    import('@/lib/core/outbox/service'),
    import('@/lib/workspaces/list'),
    import('@/lib/admin/organizations/settings'),
    import('@/lib/workspaces/organization-workspaces'),
  ])
  return {
    db,
    schema,
    and,
    eq,
    inArray,
    isNull,
    or,
    ensureUserInOrganization,
    ensureMemberWorkspace,
    ensureViewerMemberWorkspace,
    handlers: memberWorkspaceOutboxHandlers,
    events,
    processOutboxEventById,
    listWorkspacesForViewer,
    transferOrganizationOwnership,
    removeUserFromOrganization,
    updateAdminOrganizationMemberWorkspaces,
    detachOrganizationWorkspaces,
  }
}

const platformAdmin: AdminPrincipal = {
  kind: 'admin',
  access: 'write',
  credential: { kind: 'environment', humanEmail: 'operator@sim.test' },
}

describe('member workspaces in PostgreSQL', () => {
  let runtime: Awaited<ReturnType<typeof loadRuntime>>
  let organizationId: string
  let ownerId: string
  const userIds: string[] = []

  beforeAll(async () => {
    runtime = await loadRuntime()
  }, 30_000)

  async function insertUsers(count: number): Promise<string[]> {
    const ids = Array.from({ length: count }, () => generateId())
    userIds.push(...ids)
    const now = new Date()
    await runtime.db.insert(runtime.schema.user).values(
      ids.map((id) => ({
        id,
        name: `Ada ${id}`,
        email: `${id}@member-workspaces.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    return ids
  }

  async function addMembers(ids: string[]) {
    await runtime.db
      .insert(runtime.schema.member)
      .values(ids.map((userId) => ({ id: generateId(), userId, organizationId, role: 'member' })))
  }

  async function setEnabled(enabled: boolean) {
    const { db, schema, eq } = runtime
    await db
      .update(schema.organization)
      .set({ memberWorkspacesEnabled: enabled })
      .where(eq(schema.organization.id, organizationId))
  }

  async function memberWorkspaces(userId: string) {
    const { db, schema, and, eq, isNull } = runtime
    return db
      .select()
      .from(schema.workspace)
      .where(
        and(
          eq(schema.workspace.organizationId, organizationId),
          eq(schema.workspace.memberUserId, userId),
          isNull(schema.workspace.archivedAt)
        )
      )
  }

  async function ensureEvents(userId: string) {
    const { db, schema, eq } = runtime
    const rows = await db
      .select({ id: schema.outboxEvent.id, payload: schema.outboxEvent.payload })
      .from(schema.outboxEvent)
      .where(eq(schema.outboxEvent.eventType, runtime.events.MEMBER_WORKSPACE_ENSURE_EVENT))
    return rows.filter(
      (row) =>
        (row.payload as { userId?: string; organizationId?: string }).userId === userId &&
        (row.payload as { organizationId?: string }).organizationId === organizationId
    )
  }

  async function backfillEvents() {
    const { db, schema, eq } = runtime
    const rows = await db
      .select({ payload: schema.outboxEvent.payload })
      .from(schema.outboxEvent)
      .where(eq(schema.outboxEvent.eventType, runtime.events.MEMBER_WORKSPACE_BACKFILL_EVENT))
    return rows.filter(
      (row) => (row.payload as { organizationId?: string }).organizationId === organizationId
    )
  }

  function runBackfill(
    payload: Record<string, unknown>,
    checkpointPayload: (patch: Record<string, unknown>) => Promise<void> = async () => {}
  ) {
    return runtime.handlers[runtime.events.MEMBER_WORKSPACE_BACKFILL_EVENT](payload, {
      eventId: generateId(),
      eventType: runtime.events.MEMBER_WORKSPACE_BACKFILL_EVENT,
      attempts: 0,
      maxAttempts: 10,
      signal: new AbortController().signal,
      checkpointPayload,
    })
  }

  beforeEach(async () => {
    vi.stubEnv('DB_TX_TRIPWIRE', 'throw')
    const { db, schema } = runtime
    organizationId = generateId()
    ;[ownerId] = await insertUsers(1)
    const now = new Date()
    await db.insert(schema.organization).values({
      id: organizationId,
      name: 'Member workspaces test',
      slug: organizationId,
      createdAt: now,
    })
    await db
      .insert(schema.member)
      .values({ id: generateId(), userId: ownerId, organizationId, role: 'owner' })
    await db.insert(schema.subscription).values({
      id: generateId(),
      plan: 'enterprise',
      referenceId: organizationId,
      status: 'active',
      seats: 100,
      metadata: { plan: 'enterprise', referenceId: organizationId, seats: 100, monthlyPrice: 100 },
      periodStart: now,
      periodEnd: new Date(now.getTime() + 86_400_000),
    })
    /** The default group withholds workspace creation; a member workspace does not need it. */
    await db.insert(schema.permissionGroup).values({
      id: generateId(),
      organizationId,
      name: 'Default',
      config: { disableWorkspaceCreation: true },
      createdBy: ownerId,
      isDefault: true,
    })
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    failingUserIds.clear()
    const { db, schema, eq, inArray, or } = runtime
    await db
      .delete(schema.outboxEvent)
      .where(
        inArray(schema.outboxEvent.eventType, [
          runtime.events.MEMBER_WORKSPACE_ENSURE_EVENT,
          runtime.events.MEMBER_WORKSPACE_BACKFILL_EVENT,
        ])
      )
    const workspaces = await db
      .select({ id: schema.workspace.id, projectId: schema.workspace.projectId })
      .from(schema.workspace)
      /** Includes workspaces a test detached from the organization. */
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
    await db.delete(schema.subscription).where(eq(schema.subscription.referenceId, organizationId))
    await db.delete(schema.organization).where(eq(schema.organization.id, organizationId))
    await db.delete(schema.user).where(inArray(schema.user.id, userIds.splice(0)))
  })

  it('creates nothing when the organization has member workspaces off', async () => {
    const [userId] = await insertUsers(1)
    const joined = await runtime.ensureUserInOrganization({
      userId,
      organizationId,
      role: 'member',
    })
    expect(joined.success).toBe(true)

    expect(await ensureEvents(userId)).toHaveLength(0)
    expect(await runtime.ensureMemberWorkspace({ organizationId, userId })).toBe('skipped')
    expect(await runtime.ensureViewerMemberWorkspace(userId)).toBe(false)
    expect(await memberWorkspaces(userId)).toHaveLength(0)
  })

  it('gives a plain member joining an enabled organization their own governed workspace', async () => {
    await setEnabled(true)
    const [userId] = await insertUsers(1)
    const joined = await runtime.ensureUserInOrganization({
      userId,
      organizationId,
      role: 'member',
    })
    expect(joined.success).toBe(true)

    const [event] = await ensureEvents(userId)
    expect(event).toBeDefined()
    expect(await runtime.processOutboxEventById(event.id, runtime.handlers)).toBe('completed')

    const [created] = await memberWorkspaces(userId)
    expect(created).toMatchObject({
      workspaceMode: 'organization',
      ownerId: userId,
      billedAccountUserId: ownerId,
      name: "Ada's Workspace",
    })
    const { db, schema, eq } = runtime
    const grants = await db
      .select({ userId: schema.permissions.userId, type: schema.permissions.permissionType })
      .from(schema.permissions)
      .where(eq(schema.permissions.entityId, created.id))
    /** The owner is an admin through their role, so no explicit row per member workspace. */
    expect(grants).toEqual([{ userId, type: 'admin' }])
  })

  it('makes exactly one per member under repeated and concurrent creation', async () => {
    await setEnabled(true)
    const [userId] = await insertUsers(1)
    await addMembers([userId])

    const outcomes = await Promise.all(
      Array.from({ length: 6 }, () => runtime.ensureMemberWorkspace({ organizationId, userId }))
    )
    expect(outcomes.filter((outcome) => outcome === 'created')).toHaveLength(1)
    expect(await memberWorkspaces(userId)).toHaveLength(1)
  })

  it('creates on first load when the queued creation has not run, and never for a non-member', async () => {
    await setEnabled(true)
    const [memberId, outsiderId] = await insertUsers(2)
    await addMembers([memberId])

    await runtime.ensureViewerMemberWorkspace(memberId)
    expect(await memberWorkspaces(memberId)).toHaveLength(1)

    /** Not a member: neither path creates one. */
    expect(await runtime.ensureMemberWorkspace({ organizationId, userId: outsiderId })).toBe(
      'skipped'
    )
    await runtime.ensureViewerMemberWorkspace(outsiderId)
    expect(await memberWorkspaces(outsiderId)).toHaveLength(0)
  })

  it('keeps other members’ workspaces out of an admin’s list but not their own', async () => {
    await setEnabled(true)
    const [userId] = await insertUsers(1)
    await addMembers([userId])
    await runtime.ensureMemberWorkspace({ organizationId, userId })
    await runtime.ensureMemberWorkspace({ organizationId, userId: ownerId })
    const [memberWorkspace] = await memberWorkspaces(userId)
    const [ownerWorkspace] = await memberWorkspaces(ownerId)

    const ownerList = await runtime.listWorkspacesForViewer({
      userId: ownerId,
      activeOrganizationId: organizationId,
    })
    const ownerIds = ownerList.workspaces.map((ws) => ws.id)
    expect(ownerIds).toContain(ownerWorkspace.id)
    expect(ownerIds).not.toContain(memberWorkspace.id)

    const memberList = await runtime.listWorkspacesForViewer({
      userId,
      activeOrganizationId: organizationId,
    })
    expect(memberList.workspaces.map((ws) => ws.id)).toEqual([memberWorkspace.id])

    /** Once the owner opens it, it stays in their list, so the page they are on is listed. */
    await runtime.db
      .insert(runtime.schema.workspaceVisit)
      .values({ userId: ownerId, workspaceId: memberWorkspace.id })
    const afterVisit = await runtime.listWorkspacesForViewer({
      userId: ownerId,
      activeOrganizationId: organizationId,
    })
    expect(afterVisit.workspaces.map((ws) => ws.id)).toContain(memberWorkspace.id)
  })

  it('creates nothing for an organization whose plan lapsed', async () => {
    await setEnabled(true)
    const [userId] = await insertUsers(1)
    await addMembers([userId])
    const { db, schema, eq } = runtime
    await db
      .update(schema.subscription)
      .set({ status: 'canceled' })
      .where(eq(schema.subscription.referenceId, organizationId))

    expect(await runtime.ensureMemberWorkspace({ organizationId, userId })).toBe('skipped')
    /** Member workspaces still apply, so the load re-lists instead of making an ordinary one. */
    expect(await runtime.ensureViewerMemberWorkspace(userId)).toBe(true)
    expect(await memberWorkspaces(userId)).toHaveLength(0)
  })

  it('keeps member workspaces out of a new owner’s list after an ownership transfer', async () => {
    await setEnabled(true)
    const [adminId, userId] = await insertUsers(2)
    const { db, schema, and, eq, inArray } = runtime
    await db
      .insert(schema.member)
      .values({ id: generateId(), userId: adminId, organizationId, role: 'admin' })
    await addMembers([userId])
    await db
      .insert(schema.userStats)
      .values(
        [ownerId, adminId].map((id) => ({ id: generateId(), userId: id, billingBlocked: false }))
      )
    for (const id of [ownerId, adminId, userId]) {
      await runtime.ensureMemberWorkspace({ organizationId, userId: id })
    }
    const [previousOwnerWorkspace] = await memberWorkspaces(ownerId)
    const [newOwnerWorkspace] = await memberWorkspaces(adminId)
    const [memberWorkspace] = await memberWorkspaces(userId)

    const transfer = await runtime.transferOrganizationOwnership({
      organizationId,
      currentOwnerUserId: ownerId,
      newOwnerUserId: adminId,
    })
    expect(transfer.success).toBe(true)

    const newOwnerGrants = await db
      .select({ workspaceId: schema.permissions.entityId })
      .from(schema.permissions)
      .where(
        and(
          eq(schema.permissions.userId, adminId),
          inArray(schema.permissions.entityId, [previousOwnerWorkspace.id, memberWorkspace.id])
        )
      )
    expect(newOwnerGrants).toHaveLength(0)

    const list = await runtime.listWorkspacesForViewer({
      userId: adminId,
      activeOrganizationId: organizationId,
    })
    expect(list.workspaces.map((ws) => ws.id)).toEqual([newOwnerWorkspace.id])

    const [stillTheirs] = await memberWorkspaces(ownerId)
    expect(stillTheirs).toMatchObject({ id: previousOwnerWorkspace.id, ownerId })
  })

  it('backfills every existing member in bounded batches when turned on', async () => {
    /** One more than a batch with the owner, so the walk takes two runs. */
    const memberIds = await insertUsers(100)
    await addMembers(memberIds)
    await setEnabled(true)

    let payload: Record<string, unknown> = { organizationId }
    let runs = 0
    for (;;) {
      runs++
      const result = await runBackfill(payload, async (patch) => {
        payload = { ...payload, ...patch }
      })
      if (!result) break
      expect(result.outcome).toBe('deferred')
      expect(runs).toBeLessThan(5)
    }
    expect(runs).toBe(2)

    for (const userId of [ownerId, ...memberIds]) {
      expect(await memberWorkspaces(userId)).toHaveLength(1)
    }
  })

  it('stops a backfill at once when member workspaces are off', async () => {
    /** One more than a batch with the owner: a walk that ignored the setting would ask to continue. */
    const memberIds = await insertUsers(100)
    await addMembers(memberIds)
    await setEnabled(false)

    expect(await runBackfill({ organizationId })).toBeUndefined()
    const created = await runtime.db
      .select({ id: runtime.schema.workspace.id })
      .from(runtime.schema.workspace)
      .where(runtime.eq(runtime.schema.workspace.organizationId, organizationId))
    expect(created).toHaveLength(0)
  })

  it('defers one member’s failed creation to its own retry and carries on with the rest', async () => {
    const memberIds = await insertUsers(3)
    await addMembers(memberIds)
    await setEnabled(true)
    /** First in walk order, so the members after it show the walk continued. */
    const [failingId, ...otherIds] = [...memberIds].sort()
    failingUserIds.add(failingId)

    expect(await runBackfill({ organizationId })).toBeUndefined()
    for (const id of [ownerId, ...otherIds]) {
      expect(await memberWorkspaces(id)).toHaveLength(1)
    }
    const [retry] = await ensureEvents(failingId)
    expect(retry).toBeDefined()

    failingUserIds.clear()
    expect(await runtime.processOutboxEventById(retry.id, runtime.handlers)).toBe('completed')
    expect(await memberWorkspaces(failingId)).toHaveLength(1)
  })

  it('hands a departed member’s workspace back to the organization and gives a rejoin a new one', async () => {
    await setEnabled(true)
    const [userId] = await insertUsers(1)
    await addMembers([userId])
    await runtime.ensureMemberWorkspace({ organizationId, userId })
    const [departed] = await memberWorkspaces(userId)
    const { db, schema, and, eq } = runtime
    const [membership] = await db
      .select({ id: schema.member.id })
      .from(schema.member)
      .where(
        and(eq(schema.member.userId, userId), eq(schema.member.organizationId, organizationId))
      )

    const removed = await runtime.removeUserFromOrganization({
      userId,
      organizationId,
      memberId: membership.id,
      skipBillingLogic: true,
    })
    expect(removed.success).toBe(true)
    const [handedBack] = await db
      .select({ memberUserId: schema.workspace.memberUserId })
      .from(schema.workspace)
      .where(eq(schema.workspace.id, departed.id))
    expect(handedBack.memberUserId).toBeNull()
    const ownerList = await runtime.listWorkspacesForViewer({
      userId: ownerId,
      activeOrganizationId: organizationId,
    })
    expect(ownerList.workspaces.map((ws) => ws.id)).toContain(departed.id)

    const rejoined = await runtime.ensureUserInOrganization({
      userId,
      organizationId,
      role: 'member',
    })
    expect(rejoined.success).toBe(true)
    expect(await runtime.ensureMemberWorkspace({ organizationId, userId })).toBe('created')
    const [fresh] = await memberWorkspaces(userId)
    expect(fresh.id).not.toBe(departed.id)
  })

  it('stops marking a workspace as a member workspace once it leaves the organization', async () => {
    await setEnabled(true)
    const [userId] = await insertUsers(1)
    await addMembers([userId])
    await runtime.ensureMemberWorkspace({ organizationId, userId })
    const [moved] = await memberWorkspaces(userId)
    const { db, schema, eq } = runtime
    /** Detach moves storage to a person's ledger, whose row must exist. */
    await db
      .insert(schema.userStats)
      .values(
        [ownerId, userId].map((id) => ({ id: generateId(), userId: id, billingBlocked: false }))
      )

    await runtime.detachOrganizationWorkspaces(organizationId)

    const [detached] = await db
      .select({
        organizationId: schema.workspace.organizationId,
        memberUserId: schema.workspace.memberUserId,
      })
      .from(schema.workspace)
      .where(eq(schema.workspace.id, moved.id))
    expect(detached).toEqual({ organizationId: null, memberUserId: null })
  })

  it('turns member workspaces on only for Enterprise, queueing the backfill with the setting', async () => {
    const { db, schema, eq } = runtime
    await db
      .update(schema.subscription)
      .set({ plan: 'team' })
      .where(eq(schema.subscription.referenceId, organizationId))
    await expect(
      runtime.updateAdminOrganizationMemberWorkspaces.execute({
        principal: platformAdmin,
        input: { organizationId, enabled: true },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(await backfillEvents()).toHaveLength(0)

    await db
      .update(schema.subscription)
      .set({ plan: 'enterprise' })
      .where(eq(schema.subscription.referenceId, organizationId))
    await runtime.updateAdminOrganizationMemberWorkspaces.execute({
      principal: platformAdmin,
      input: { organizationId, enabled: true },
    })
    const [stored] = await db
      .select({ enabled: schema.organization.memberWorkspacesEnabled })
      .from(schema.organization)
      .where(eq(schema.organization.id, organizationId))
    expect(stored.enabled).toBe(true)
    expect(await backfillEvents()).toHaveLength(1)
    /** Each turn-on starts a fresh walk from the first member. */
    await runtime.updateAdminOrganizationMemberWorkspaces.execute({
      principal: platformAdmin,
      input: { organizationId, enabled: true },
    })
    expect(await backfillEvents()).toHaveLength(2)

    await runtime.updateAdminOrganizationMemberWorkspaces.execute({
      principal: platformAdmin,
      input: { organizationId, enabled: false },
    })
    expect(await backfillEvents()).toHaveLength(2)
  })
})
