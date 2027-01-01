import { AuditAction, AuditResourceType, recordAuditOnce } from '@sim/audit'
import { db } from '@sim/db'
import {
  auditLog,
  customBlock,
  invitationWorkspaceGrant,
  member,
  organization,
  organizationMemberUsageLimit,
  organizationWebhookEndpoint,
  organizationWebhookEvent,
  outboxEvent,
  permissionAccessRequest,
  permissions,
  usageLog,
  user,
  userStats,
  workflow,
  workflowBlocks,
  workflowDeploymentVersion,
  workspace,
  workspaceUsageBudget,
} from '@sim/db/schema'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { generateId, generateShortId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { type AuditLogFilterParams, queryAuditLogs } from '@/lib/audit-logs/query'
import { recordUsage } from '@/lib/billing/core/usage-log'
import { createPendingInvitation } from '@/lib/invitations/send'
import { ORGANIZATION_WEBHOOK_FANOUT_EVENT } from '@/lib/organization-webhooks/events'
import {
  getWorkspaceMoveOperation,
  getWorkspaceMovePreflight,
  moveWorkspaceToOrganization,
  type WorkspaceMoveError,
} from '@/lib/workspaces/admin-move'
import { findRetainedCollaboratorCaps } from '@/lib/workspaces/admin-move-source-impact'
import { WORKSPACE_MODE } from '@/lib/workspaces/policy'
import { POST as moveWorkspaceRoute } from '@/app/api/v1/admin/dashboard/workspaces/[id]/move/route'

const { mockAdminApiAuthenticate } = vi.hoisted(() => ({
  mockAdminApiAuthenticate: vi.fn(),
}))

vi.mock('@/lib/api/server/admin/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/server/admin/auth')>()),
  adminApiAuth: { authenticate: mockAdminApiAuthenticate },
}))

readTestDatabaseUrl()

const userIds: string[] = []
const organizationIds: string[] = []
const workspaceIds: string[] = []
const operationIds: string[] = []
const customBlockIds: string[] = []

async function createUser() {
  const id = generateId()
  userIds.push(id)
  await db.insert(user).values({
    id,
    name: 'Move fixture',
    email: `${id}@example.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(userStats).values({ id: generateId(), userId: id })
  return id
}

async function createOrganization() {
  const ownerId = await createUser()
  const id = generateId()
  organizationIds.push(id)
  await db.insert(organization).values({ id, name: `Org ${id}`, slug: id, createdAt: new Date() })
  await db
    .insert(member)
    .values({ id: generateId(), organizationId: id, userId: ownerId, role: 'owner' })
  return { id, ownerId }
}

async function createWorkspace(params: {
  ownerId: string
  organization?: { id: string; ownerId: string }
  forkedFromWorkspaceId?: string
}) {
  const id = generateId()
  workspaceIds.push(id)
  await insertWorkspaceFixture(db, {
    id,
    name: `Workspace ${id}`,
    ownerId: params.ownerId,
    organizationId: params.organization?.id ?? null,
    workspaceMode: params.organization ? WORKSPACE_MODE.ORGANIZATION : WORKSPACE_MODE.PERSONAL,
    billedAccountUserId: params.organization?.ownerId ?? params.ownerId,
    forkedFromWorkspaceId: params.forkedFromWorkspaceId ?? null,
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId: params.ownerId,
    entityType: 'workspace',
    entityId: id,
    permissionType: 'admin',
  })
  return id
}

async function createWorkflow(workspaceId: string, userId: string, isDeployed = false) {
  const id = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id,
    userId,
    workspaceId,
    name: `Move fixture workflow ${id}`,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
    isDeployed,
  })
  return id
}

async function publishCustomBlock(organizationId: string, workflowId: string) {
  const id = generateId()
  const type = `custom_block_${generateShortId(10).toLowerCase()}`
  await db
    .insert(customBlock)
    .values({ id, organizationId, workflowId, type, name: `Block ${type}` })
  customBlockIds.push(id)
  return { id, type }
}

async function placeBlock(workflowId: string, type: string) {
  await db.insert(workflowBlocks).values({
    id: generateId(),
    workflowId,
    type,
    name: 'Placed custom block',
    positionX: '0',
    positionY: '0',
  })
}

function newOperationId() {
  const id = generateId()
  operationIds.push(id)
  return id
}

async function readWorkspace(id: string) {
  const [row] = await db
    .select({
      organizationId: workspace.organizationId,
      workspaceMode: workspace.workspaceMode,
      billedAccountUserId: workspace.billedAccountUserId,
    })
    .from(workspace)
    .where(eq(workspace.id, id))
  return row
}

/** Subscribes the organization to membership events, so moves record them. */
async function subscribeToMembershipEvents(organizationId: string) {
  await db.insert(organizationWebhookEndpoint).values({
    id: generateId(),
    organizationId,
    url: 'https://hooks.example.test/sim',
    eventTypes: ['workspace.member.added', 'workspace.member.removed'],
    encryptedSecret: 'not-read-by-these-tests',
  })
}

/** The membership events recorded for the organization, as its endpoints would receive them. */
async function membershipEvents(organizationId: string) {
  const rows = await db
    .select({ type: organizationWebhookEvent.type, payload: organizationWebhookEvent.payload })
    .from(organizationWebhookEvent)
    .where(eq(organizationWebhookEvent.organizationId, organizationId))
  return rows.map(({ type, payload }) => ({ type, data: (payload as { data: unknown }).data }))
}

afterAll(async () => {
  const auditedIds = [...workspaceIds, ...organizationIds, ...customBlockIds]
  if (auditedIds.length) await db.delete(auditLog).where(inArray(auditLog.resourceId, auditedIds))
  if (operationIds.length) await db.delete(outboxEvent).where(inArray(outboxEvent.id, operationIds))
  if (workspaceIds.length) {
    await db.delete(permissions).where(inArray(permissions.entityId, workspaceIds))
    await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  }
  // After the permissions, whose deletion the triggers announce too.
  if (organizationIds.length) {
    const events = await db
      .select({ id: organizationWebhookEvent.id })
      .from(organizationWebhookEvent)
      .where(inArray(organizationWebhookEvent.organizationId, organizationIds))
    if (events.length) {
      await db.delete(outboxEvent).where(
        inArray(
          outboxEvent.id,
          events.map(({ id }) => `${ORGANIZATION_WEBHOOK_FANOUT_EVENT}:${id}`)
        )
      )
      await db
        .delete(organizationWebhookEvent)
        .where(inArray(organizationWebhookEvent.organizationId, organizationIds))
    }
  }
  if (organizationIds.length) {
    await db.delete(usageLog).where(inArray(usageLog.billingEntityId, organizationIds))
    await db
      .delete(workspaceUsageBudget)
      .where(inArray(workspaceUsageBudget.organizationId, organizationIds))
    await db
      .delete(organizationMemberUsageLimit)
      .where(inArray(organizationMemberUsageLimit.organizationId, organizationIds))
  }
  if (organizationIds.length)
    await db.delete(organization).where(inArray(organization.id, organizationIds))
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds))
})

describe('moveWorkspaceToOrganization against PostgreSQL', () => {
  it('moves a personal workspace into an organization and replays the confirmed operation', async () => {
    const ownerId = await createUser()
    const destination = await createOrganization()
    const workspaceId = await createWorkspace({ ownerId })
    const operationId = newOperationId()
    const move = () =>
      moveWorkspaceToOrganization({
        workspaceId,
        destinationOrganizationId: destination.id,
        adminEmail: 'admin@example.test',
        expectedOwnerId: ownerId,
        auditOperationId: operationId,
        operationCorrelationId: operationId,
        durableOperationId: operationId,
      })

    const applied = await move()

    expect(applied.workspace).toMatchObject({ id: workspaceId, organizationId: destination.id })
    expect(applied.sourceOrganization).toBeNull()
    expect(await readWorkspace(workspaceId)).toEqual({
      organizationId: destination.id,
      workspaceMode: WORKSPACE_MODE.ORGANIZATION,
      billedAccountUserId: destination.ownerId,
    })
    const destinationOwnerGrant = await db
      .select({ permissionType: permissions.permissionType })
      .from(permissions)
      .where(eq(permissions.userId, destination.ownerId))
    expect(destinationOwnerGrant).toEqual([{ permissionType: 'admin' }])
    const [operation] = await db
      .select({ status: outboxEvent.status, payload: outboxEvent.payload })
      .from(outboxEvent)
      .where(eq(outboxEvent.id, operationId))
    expect(operation).toMatchObject({
      status: 'completed',
      payload: { audit: { sourceOrganizationId: null } },
    })

    const replayed = await move()
    expect(replayed.workspace).toMatchObject({ id: workspaceId, organizationId: destination.id })
    expect(
      await db
        .select({ id: outboxEvent.id })
        .from(outboxEvent)
        .where(eq(outboxEvent.id, operationId))
    ).toHaveLength(1)

    await expect(
      moveWorkspaceToOrganization({
        workspaceId,
        destinationOrganizationId: destination.id,
        adminEmail: 'admin@example.test',
        expectedOwnerId: ownerId,
        durableOperationId: newOperationId(),
      })
    ).rejects.toMatchObject<Partial<WorkspaceMoveError>>({ code: 'already-organization-workspace' })

    const reloaded = await getWorkspaceMoveOperation(
      workspaceId,
      destination.id,
      ownerId,
      operationId
    )
    expect(reloaded).toMatchObject({ operationId, sourceOrganization: null })
  })

  it('moves between organizations, unpublishing only blocks bound to the moving workspace', async () => {
    const source = await createOrganization()
    const destination = await createOrganization()
    const workspaceId = await createWorkspace({ ownerId: source.ownerId, organization: source })
    const siblingId = await createWorkspace({ ownerId: source.ownerId, organization: source })
    const movingWorkflow = await createWorkflow(workspaceId, source.ownerId)
    const deployedMovingWorkflow = await createWorkflow(workspaceId, source.ownerId, true)
    const siblingWorkflow = await createWorkflow(siblingId, source.ownerId)
    const outbound = await publishCustomBlock(source.id, movingWorkflow)
    const inbound = await publishCustomBlock(source.id, siblingWorkflow)
    await placeBlock(movingWorkflow, outbound.type)
    await placeBlock(movingWorkflow, inbound.type)
    await db.insert(workflowDeploymentVersion).values({
      id: generateId(),
      workflowId: deployedMovingWorkflow,
      version: 1,
      isActive: true,
      state: { blocks: { placed: { id: 'placed', type: inbound.type } }, edges: [] },
    })

    const preflight = await getWorkspaceMovePreflight(workspaceId, destination.id)

    expect(preflight.blockers).toEqual([])
    expect(preflight.sourceOrganizationImpact.unpublishedCustomBlocks).toEqual([
      expect.objectContaining({ id: outbound.id }),
    ])
    expect(preflight.sourceOrganizationImpact.inboundCustomBlocks).toEqual([
      expect.objectContaining({ id: inbound.id, movingWorkspaceUsage: { live: 2, deployed: 1 } }),
    ])
    expect(preflight.notices).toContainEqual(expect.stringContaining('will stop resolving'))

    const operationId = newOperationId()
    const move = () =>
      moveWorkspaceToOrganization({
        workspaceId,
        destinationOrganizationId: destination.id,
        adminEmail: 'admin@example.test',
        auditOperationId: operationId,
        operationCorrelationId: operationId,
        durableOperationId: operationId,
      })

    const applied = await move()

    expect(applied.sourceOrganization?.id).toBe(source.id)
    expect(applied.sourceOrganizationImpact.unpublishedCustomBlocks.map(({ id }) => id)).toEqual([
      outbound.id,
    ])
    expect(await readWorkspace(workspaceId)).toEqual({
      organizationId: destination.id,
      workspaceMode: WORKSPACE_MODE.ORGANIZATION,
      billedAccountUserId: destination.ownerId,
    })
    const remainingBlocks = await db
      .select({ id: customBlock.id })
      .from(customBlock)
      .where(inArray(customBlock.id, [outbound.id, inbound.id]))
    expect(remainingBlocks).toEqual([{ id: inbound.id }])

    const replayed = await move()
    expect(replayed.sourceOrganization?.id).toBe(source.id)
    expect(replayed.sourceOrganizationImpact.unpublishedCustomBlocks.map(({ id }) => id)).toEqual([
      outbound.id,
    ])
  })

  it('announces every carried member to the organization the workspace leaves and the one it joins, once', async () => {
    const source = await createOrganization()
    const destination = await createOrganization()
    const workspaceId = await createWorkspace({ ownerId: source.ownerId, organization: source })
    const memberId = await createUser()
    await db.insert(permissions).values({
      id: generateId(),
      userId: memberId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'write',
    })
    await subscribeToMembershipEvents(source.id)
    await subscribeToMembershipEvents(destination.id)
    const added = (userId: string, permission: 'admin' | 'write') => ({
      type: 'workspace.member.added',
      data: { workspaceId, userId, permission },
    })
    const removed = (userId: string) => ({
      type: 'workspace.member.removed',
      data: { workspaceId, userId },
    })
    const expectEvents = async (organizationId: string, expected: object[]) => {
      const events = await membershipEvents(organizationId)
      expect(events).toHaveLength(expected.length)
      expect(events).toEqual(expect.arrayContaining(expected))
    }

    // The destination owner joins through the move's own grant, which the trigger announces.
    await moveWorkspaceToOrganization({
      workspaceId,
      destinationOrganizationId: destination.id,
      adminEmail: 'admin@example.test',
      durableOperationId: newOperationId(),
    })
    await expectEvents(source.id, [removed(source.ownerId), removed(memberId)])
    await expectEvents(destination.id, [
      added(source.ownerId, 'admin'),
      added(memberId, 'write'),
      added(destination.ownerId, 'admin'),
    ])

    // Moving back, the destination owner is already a member, so their grant writes no new row.
    await moveWorkspaceToOrganization({
      workspaceId,
      destinationOrganizationId: source.id,
      adminEmail: 'admin@example.test',
      durableOperationId: newOperationId(),
    })
    await expectEvents(source.id, [
      removed(source.ownerId),
      removed(memberId),
      added(source.ownerId, 'admin'),
      added(memberId, 'write'),
      added(destination.ownerId, 'admin'),
    ])
    await expectEvents(destination.id, [
      added(source.ownerId, 'admin'),
      added(memberId, 'write'),
      added(destination.ownerId, 'admin'),
      removed(source.ownerId),
      removed(memberId),
      removed(destination.ownerId),
    ])
  })

  it('waits for a member removal in flight and announces the member only to the organization it left', async () => {
    const source = await createOrganization()
    const destination = await createOrganization()
    const workspaceId = await createWorkspace({ ownerId: source.ownerId, organization: source })
    const memberId = await createUser()
    await db.insert(permissions).values({
      id: generateId(),
      userId: memberId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'write',
    })
    await subscribeToMembershipEvents(source.id)
    await subscribeToMembershipEvents(destination.id)

    const removed = createDeferred<number>()
    const commitRemoval = createDeferred<void>()
    const removal = db.transaction(async (tx) => {
      const [backend] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      await tx
        .delete(permissions)
        .where(and(eq(permissions.entityId, workspaceId), eq(permissions.userId, memberId)))
      removed.resolve(backend.pid)
      await commitRemoval.promise
    })
    removal.catch(removed.reject)
    const removalPid = await removed.promise

    const move = moveWorkspaceToOrganization({
      workspaceId,
      destinationOrganizationId: destination.id,
      adminEmail: 'admin@example.test',
      durableOperationId: newOperationId(),
    })
    try {
      await expect
        .poll(
          async () =>
            (
              await db.execute(sql`
                SELECT pid FROM pg_stat_activity
                WHERE datname = current_database() AND ${removalPid} = ANY(pg_blocking_pids(pid))
              `)
            ).length,
          { timeout: 5_000, interval: 10 }
        )
        .toBe(1)
    } finally {
      commitRemoval.resolve()
      await removal
    }
    await move

    const events = [
      ...(await membershipEvents(source.id)),
      ...(await membershipEvents(destination.id)),
    ]
    expect(events.filter(({ data }) => (data as { userId: string }).userId === memberId)).toEqual([
      { type: 'workspace.member.removed', data: { workspaceId, userId: memberId } },
    ])
    expect(await membershipEvents(destination.id)).toHaveLength(2)
  })

  it('cancels the pending requests a moving workspace leaves behind in its old organization', async () => {
    const source = await createOrganization()
    const destination = await createOrganization()
    const workspaceId = await createWorkspace({ ownerId: source.ownerId, organization: source })
    const requesterId = await createUser()
    const [requested] = await db
      .insert(permissionAccessRequest)
      .values({
        id: generateId(),
        organizationId: source.id,
        requesterId,
        workspaceId,
        scopeKey: `workspace:${workspaceId}`,
        targetKey: 'workspace_membership:member',
        target: { kind: 'workspace_membership', id: 'member', permission: 'read' },
        targetLabel: 'Join the workspace',
        membershipId: generateId(),
      })
      .returning({ id: permissionAccessRequest.id })

    await moveWorkspaceToOrganization({
      workspaceId,
      destinationOrganizationId: destination.id,
      adminEmail: 'admin@example.test',
      durableOperationId: newOperationId(),
    })

    expect(
      await db
        .select({
          status: permissionAccessRequest.status,
          decisionReason: permissionAccessRequest.decisionReason,
        })
        .from(permissionAccessRequest)
        .where(eq(permissionAccessRequest.id, requested.id))
    ).toEqual([{ status: 'cancelled', decisionReason: 'The workspace left the organization.' }])
  })

  it("keeps a Chat stand-in's grant held to approval when a move merges it into an admin's invitation", async () => {
    const ownerId = await createUser()
    const destination = await createOrganization()
    const workspaceId = await createWorkspace({ ownerId })
    const destinationWorkspaceId = await createWorkspace({
      ownerId: destination.ownerId,
      organization: destination,
    })
    const email = `${generateId()}@invitee.test`
    await createPendingInvitation({
      kind: 'workspace',
      email,
      inviterId: ownerId,
      senderHoldsGrants: false,
      organizationId: null,
      role: 'member',
      grants: [{ workspaceId, permission: 'write' }],
    })
    const { invitationId: admins } = await createPendingInvitation({
      kind: 'workspace',
      email,
      inviterId: destination.ownerId,
      senderHoldsGrants: true,
      organizationId: destination.id,
      role: 'member',
      grants: [{ workspaceId: destinationWorkspaceId, permission: 'write' }],
    })

    const operationId = newOperationId()
    await moveWorkspaceToOrganization({
      workspaceId,
      destinationOrganizationId: destination.id,
      adminEmail: 'admin@example.test',
      auditOperationId: operationId,
      operationCorrelationId: operationId,
      durableOperationId: operationId,
    })

    const grants = await db
      .select({
        workspaceId: invitationWorkspaceGrant.workspaceId,
        senderHoldsGrants: invitationWorkspaceGrant.senderHoldsGrants,
      })
      .from(invitationWorkspaceGrant)
      .where(eq(invitationWorkspaceGrant.invitationId, admins))
    expect(grants).toEqual(
      expect.arrayContaining([
        { workspaceId, senderHoldsGrants: false },
        { workspaceId: destinationWorkspaceId, senderHoldsGrants: true },
      ])
    )
    expect(grants).toHaveLength(2)
  })

  it('refuses a move that would split a fork lineage across organizations', async () => {
    const source = await createOrganization()
    const destination = await createOrganization()
    const parentId = await createWorkspace({ ownerId: source.ownerId, organization: source })
    const childId = await createWorkspace({
      ownerId: source.ownerId,
      organization: source,
      forkedFromWorkspaceId: parentId,
    })
    const operationId = newOperationId()

    await expect(
      moveWorkspaceToOrganization({
        workspaceId: childId,
        destinationOrganizationId: destination.id,
        adminEmail: 'admin@example.test',
        durableOperationId: operationId,
      })
    ).rejects.toMatchObject<Partial<WorkspaceMoveError>>({ code: 'fork-lineage-conflict' })

    expect(await readWorkspace(childId)).toMatchObject({ organizationId: source.id })
    expect(
      await db
        .select({ id: outboxEvent.id })
        .from(outboxEvent)
        .where(eq(outboxEvent.id, operationId))
    ).toEqual([])
  })

  it('never attributes a service-key move to a caller-supplied admin email', async () => {
    const credentialId = generateId()
    mockAdminApiAuthenticate.mockResolvedValue({
      kind: 'admin',
      credential: { kind: 'service', credentialId },
      access: 'write',
    })
    const source = await createOrganization()
    const destination = await createOrganization()
    const workspaceId = await createWorkspace({ ownerId: source.ownerId, organization: source })
    const operationId = newOperationId()

    const response = await moveWorkspaceRoute(
      new NextRequest(
        `https://admin-move-test.sim.invalid/api/v1/admin/dashboard/workspaces/${workspaceId}/move`,
        {
          method: 'POST',
          headers: {
            authorization: 'Bearer sim_admin_integration_fixture',
            'x-admin-email': 'spoofed-cfo@sim.test',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ operationId, destinationOrganizationId: destination.id }),
        }
      ),
      { params: Promise.resolve({ id: workspaceId }) }
    )

    expect(response.status).toBe(200)
    const rows = await db
      .select({
        resourceId: auditLog.resourceId,
        actorName: auditLog.actorName,
        actorEmail: auditLog.actorEmail,
      })
      .from(auditLog)
      .where(inArray(auditLog.resourceId, [workspaceId, source.id]))
    const sourceRows = rows.filter((row) => row.resourceId === source.id)
    expect(sourceRows).toEqual([
      {
        resourceId: source.id,
        actorName: `Admin service credential ${credentialId}`,
        actorEmail: 'admin-api@sim.ai',
      },
    ])
    expect(rows.map((row) => row.actorEmail)).not.toContain('spoofed-cfo@sim.test')
  })

  it('leaves past audit entries with the source and gives the destination only what follows', async () => {
    const source = await createOrganization()
    const destination = await createOrganization()
    const workspaceId = await createWorkspace({ ownerId: source.ownerId, organization: source })
    const record = async () => {
      const id = generateId()
      await recordAuditOnce(id, {
        workspaceId,
        actorId: null,
        action: AuditAction.WORKSPACE_UPDATED,
        resourceType: AuditResourceType.WORKSPACE,
        resourceId: workspaceId,
      })
      return id
    }
    const log = async (organizationId: string, filters: AuditLogFilterParams = {}) => {
      const { data } = await queryAuditLogs(
        { organizationId, orgMemberIds: [], includeDeparted: true },
        filters,
        50
      )
      return data
    }
    const before = await record()
    const operationId = newOperationId()
    await moveWorkspaceToOrganization({
      workspaceId,
      destinationOrganizationId: destination.id,
      adminEmail: 'admin@example.test',
      expectedOwnerId: source.ownerId,
      auditOperationId: operationId,
      operationCorrelationId: operationId,
      durableOperationId: operationId,
    })
    const after = await record()

    const sourceLog = await log(source.id)
    expect(sourceLog.map((entry) => entry.id)).toContain(before)
    expect(sourceLog.map((entry) => entry.id)).not.toContain(after)
    expect(sourceLog.map((entry) => entry.description)).toContain(
      'Workspace moved out of this organization'
    )
    expect((await log(source.id, { workspaceId })).map((entry) => entry.id)).toEqual([before])
    const destinationLog = await log(destination.id)
    expect(destinationLog.map((entry) => entry.id)).toContain(after)
    expect(destinationLog.map((entry) => entry.id)).not.toContain(before)
    expect(destinationLog.map((entry) => entry.description)).toContain(
      'Moved workspace into an organization'
    )
  })

  it('reports the source default as the cap that stops applying, unless a collaborator owns the source or has their own', async () => {
    const source = await createOrganization()
    await db
      .update(organization)
      .set({ defaultMemberUsageLimit: '1' })
      .where(eq(organization.id, source.id))
    const workspaceId = await createWorkspace({ ownerId: source.ownerId, organization: source })
    const [onDefault, ownCap, noCap] = [await createUser(), await createUser(), await createUser()]
    await db.insert(permissions).values(
      [onDefault, ownCap, noCap].map((userId) => ({
        id: generateId(),
        userId,
        entityType: 'workspace' as const,
        entityId: workspaceId,
        permissionType: 'write' as const,
      }))
    )
    await db.insert(organizationMemberUsageLimit).values([
      { id: generateId(), organizationId: source.id, userId: ownCap, usageLimit: '3' },
      { id: generateId(), organizationId: source.id, userId: noCap, usageLimit: null },
    ])

    const caps = await findRetainedCollaboratorCaps(workspaceId, source.id)
    const capOf = (userId: string) =>
      caps.find((cap) => cap.userId === userId)?.sourceOrgLimitDollars
    expect(capOf(source.ownerId)).toBeNull()
    expect(capOf(onDefault)).toBe(1)
    expect(capOf(ownCap)).toBe(3)
    expect(capOf(noCap)).toBeNull()
    expect(
      caps
        .slice(0, 2)
        .map((cap) => cap.userId)
        .sort()
    ).toEqual([onDefault, ownCap].sort())
  })

  it('ends the source’s unlimited setting for people the move leaves without access there', async () => {
    const source = await createOrganization()
    const destination = await createOrganization()
    const workspaceId = await createWorkspace({ ownerId: source.ownerId, organization: source })
    const siblingId = await createWorkspace({ ownerId: source.ownerId, organization: source })
    const [leaving, staying, capped] = [await createUser(), await createUser(), await createUser()]
    await db.insert(permissions).values(
      [
        [workspaceId, leaving],
        [workspaceId, staying],
        [siblingId, staying],
        [workspaceId, capped],
      ].map(([entityId, userId]) => ({
        id: generateId(),
        userId,
        entityType: 'workspace' as const,
        entityId,
        permissionType: 'write' as const,
      }))
    )
    await db.insert(organizationMemberUsageLimit).values(
      [
        [source.ownerId, null],
        [leaving, null],
        [staying, null],
        [capped, '3'],
      ].map(([userId, usageLimit]) => ({
        id: generateId(),
        organizationId: source.id,
        userId: String(userId),
        usageLimit,
      }))
    )

    const operationId = generateId()
    operationIds.push(operationId)
    await moveWorkspaceToOrganization({
      workspaceId,
      destinationOrganizationId: destination.id,
      adminEmail: 'admin@sim.test',
      durableOperationId: operationId,
    })

    const kept = await db
      .select({ userId: organizationMemberUsageLimit.userId })
      .from(organizationMemberUsageLimit)
      .where(eq(organizationMemberUsageLimit.organizationId, source.id))
    expect(kept.map(({ userId }) => userId).sort()).toEqual(
      [source.ownerId, staying, capped].sort()
    )
  })

  it('drops the moving workspace’s credit budget, so its usage after the move is unstamped', async () => {
    const source = await createOrganization()
    const destination = await createOrganization()
    const workspaceId = await createWorkspace({ ownerId: source.ownerId, organization: source })
    const siblingId = await createWorkspace({ ownerId: source.ownerId, organization: source })
    await db.insert(workspaceUsageBudget).values([
      { workspaceId, organizationId: source.id, usageLimit: '5' },
      { workspaceId: siblingId, organizationId: source.id, usageLimit: '5' },
    ])

    await moveWorkspaceToOrganization({
      workspaceId,
      destinationOrganizationId: destination.id,
      adminEmail: 'admin@example.test',
      expectedOwnerId: source.ownerId,
      durableOperationId: newOperationId(),
    })

    const budgets = await db
      .select({ workspaceId: workspaceUsageBudget.workspaceId })
      .from(workspaceUsageBudget)
      .where(inArray(workspaceUsageBudget.workspaceId, [workspaceId, siblingId]))
    expect(budgets).toEqual([{ workspaceId: siblingId }])

    const now = Date.now()
    await recordUsage({
      userId: destination.ownerId,
      workspaceId,
      billingEntity: { type: 'organization', id: destination.id },
      billingPeriod: { start: new Date(now - 86_400_000), end: new Date(now + 86_400_000) },
      entries: [{ category: 'model', source: 'workflow', description: 'after move', cost: 1 }],
    })
    const [row] = await db
      .select({ stamp: usageLog.budgetWorkspaceId })
      .from(usageLog)
      .where(eq(usageLog.workspaceId, workspaceId))
    expect(row).toEqual({ stamp: null })
  })
})
