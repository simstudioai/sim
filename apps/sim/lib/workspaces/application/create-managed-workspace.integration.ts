import type { OrganizationApiKeyPrincipal, SessionPrincipal } from '@sim/auth/principal'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isHosted: true,
  isBillingEnabled: true,
}))
vi.mock('@/lib/posthog/server', () => ({ captureServerEvent: vi.fn() }))

const DAY_MS = 24 * 60 * 60 * 1000

async function loadRuntime() {
  const [
    { db },
    schema,
    drizzle,
    { createManagedWorkspace },
    { isManagedWorkspaceDeletionRefused },
    { detachOrganizationWorkspaces },
  ] = await Promise.all([
    import('@sim/db'),
    import('@sim/db/schema'),
    import('drizzle-orm'),
    import('@/lib/workspaces/application/create-managed-workspace'),
    import('@/lib/workspaces/managed'),
    import('@/lib/workspaces/organization-workspaces'),
  ])
  return {
    db,
    schema,
    ...drizzle,
    createManagedWorkspace,
    isManagedWorkspaceDeletionRefused,
    detachOrganizationWorkspaces,
  }
}

describe('organization-managed workspace creation in PostgreSQL', () => {
  let rt: Awaited<ReturnType<typeof loadRuntime>>
  let organizationId: string
  let otherOrganizationId: string
  let adminId: string
  let memberId: string
  let outsiderId: string
  let defaultGroupId: string
  let groupId: string
  let foreignGroupId: string
  const userIds: string[] = []

  beforeAll(async () => {
    rt = await loadRuntime()
  }, 30_000)

  function adminSession(): SessionPrincipal {
    return { kind: 'session', userId: adminId, sessionId: generateId() }
  }

  function organizationKey(
    scopes: OrganizationApiKeyPrincipal['scopes'] = ['workspaces:create']
  ): OrganizationApiKeyPrincipal {
    return {
      kind: 'organization_api_key',
      organizationId,
      keyId: generateId(),
      keyName: 'Approvals automation',
      scopes,
    }
  }

  function create(
    body: Record<string, unknown>,
    principal: SessionPrincipal | OrganizationApiKeyPrincipal = organizationKey()
  ) {
    return rt.createManagedWorkspace.execute({
      principal,
      input: { organizationId, name: 'Finance analytics', ownerUserId: memberId, ...body } as never,
    })
  }

  async function insertUsers(count: number): Promise<string[]> {
    const ids = Array.from({ length: count }, () => generateId())
    userIds.push(...ids)
    const now = new Date()
    await rt.db.insert(rt.schema.user).values(
      ids.map((id) => ({
        id,
        name: `Mo ${id}`,
        email: `${id}@managed-workspaces.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    return ids
  }

  async function insertOrganization(id: string, ownerUserId: string, plan: string) {
    const now = new Date()
    await rt.db
      .insert(rt.schema.organization)
      .values({ id, name: 'Managed workspaces test', slug: id, createdAt: now })
    await rt.db
      .insert(rt.schema.member)
      .values({ id: generateId(), userId: ownerUserId, organizationId: id, role: 'owner' })
    await rt.db.insert(rt.schema.subscription).values({
      id: generateId(),
      plan,
      referenceId: id,
      status: 'active',
      seats: 10,
      metadata: { plan, referenceId: id, seats: 10, monthlyPrice: 100 },
      periodStart: now,
      periodEnd: new Date(now.getTime() + DAY_MS),
    })
  }

  async function insertGroup(orgId: string, isDefault: boolean, config: object = {}) {
    const id = generateId()
    await rt.db.insert(rt.schema.permissionGroup).values({
      id,
      organizationId: orgId,
      name: `Group ${id}`,
      config,
      createdBy: adminId,
      isDefault,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    return id
  }

  async function readWorkspace(id: string) {
    const [row] = await rt.db
      .select()
      .from(rt.schema.workspace)
      .where(rt.eq(rt.schema.workspace.id, id))
    return row
  }

  beforeEach(async () => {
    organizationId = generateId()
    otherOrganizationId = generateId()
    let otherOwnerId: string
    ;[adminId, memberId, outsiderId, otherOwnerId] = await insertUsers(4)
    await insertOrganization(organizationId, adminId, 'enterprise')
    await rt.db
      .insert(rt.schema.member)
      .values({ id: generateId(), userId: memberId, organizationId, role: 'member' })
    await insertOrganization(otherOrganizationId, otherOwnerId, 'enterprise')
    /** The default group withholds workspace creation from members, which this path ignores. */
    defaultGroupId = await insertGroup(organizationId, true, { disableWorkspaceCreation: true })
    groupId = await insertGroup(organizationId, false)
    foreignGroupId = await insertGroup(otherOrganizationId, false)
  })

  afterEach(async () => {
    const { db, schema, inArray, or } = rt
    const organizations = [organizationId, otherOrganizationId]
    /** By owner too, so a workspace a test detached is removed with the rest. */
    const workspaces = await db
      .select({ id: schema.workspace.id, projectId: schema.workspace.projectId })
      .from(schema.workspace)
      .where(
        or(
          inArray(schema.workspace.organizationId, organizations),
          inArray(schema.workspace.ownerId, userIds)
        )
      )
    if (workspaces.length > 0) {
      const ids = workspaces.map((row) => row.id)
      await db.delete(schema.auditLog).where(inArray(schema.auditLog.workspaceId, ids))
      await db.delete(schema.workspace).where(inArray(schema.workspace.id, ids))
      await db.delete(schema.project).where(
        inArray(
          schema.project.id,
          workspaces.map((row) => row.projectId)
        )
      )
    }
    await db.delete(schema.auditLog).where(inArray(schema.auditLog.organizationId, organizations))
    await db
      .delete(schema.permissionGroup)
      .where(inArray(schema.permissionGroup.organizationId, organizations))
    await db
      .delete(schema.subscription)
      .where(inArray(schema.subscription.referenceId, organizations))
    await db.delete(schema.organization).where(inArray(schema.organization.id, organizations))
    await db.delete(schema.user).where(inArray(schema.user.id, userIds.splice(0)))
  })

  it('creates the workspace, its owner’s access, its group and the audit record together', async () => {
    const context = {
      externalRef: `REQ-${generateId()}`,
      reason: 'Quarter-end reporting',
      approvedBy: 'approver@example.com',
      evidence: ['https://example.com/requests/1'],
    }
    const result = await create({ permissionGroupId: groupId, context })

    expect(result.created).toBe(true)
    expect(result.workspace).toMatchObject({
      name: 'Finance analytics',
      ownerUserId: memberId,
      permissionGroupId: groupId,
      externalRef: context.externalRef,
    })
    const created = await readWorkspace(result.workspace.id)
    expect(created).toMatchObject({
      organizationId,
      ownerId: memberId,
      workspaceMode: 'organization',
      managedByOrganization: true,
      externalRef: context.externalRef,
      memberUserId: null,
      billedAccountUserId: adminId,
    })

    const grants = await rt.db
      .select({
        userId: rt.schema.permissions.userId,
        permissionType: rt.schema.permissions.permissionType,
      })
      .from(rt.schema.permissions)
      .where(rt.eq(rt.schema.permissions.entityId, result.workspace.id))
    expect(grants).toEqual(
      expect.arrayContaining([
        { userId: memberId, permissionType: 'admin' },
        { userId: adminId, permissionType: 'admin' },
      ])
    )
    const targets = await rt.db
      .select({ permissionGroupId: rt.schema.permissionGroupWorkspace.permissionGroupId })
      .from(rt.schema.permissionGroupWorkspace)
      .where(rt.eq(rt.schema.permissionGroupWorkspace.workspaceId, result.workspace.id))
    expect(targets).toEqual([{ permissionGroupId: groupId }])

    const [audit] = await rt.db
      .select()
      .from(rt.schema.auditLog)
      .where(rt.eq(rt.schema.auditLog.workspaceId, result.workspace.id))
    expect(audit.action).toBe('workspace.created')
    expect(audit.actorName).toBe('Approvals automation')
    expect(audit.metadata).toMatchObject({
      organizationId,
      ownerUserId: memberId,
      permissionGroupId: groupId,
      requestContext: context,
    })
  })

  it('returns the same workspace when a request is repeated', async () => {
    const body = { context: { externalRef: `REQ-${generateId()}` } }
    const first = await create(body)
    const repeat = await create(body)

    expect(repeat.created).toBe(false)
    expect(repeat.workspace).toEqual(first.workspace)
    const rows = await rt.db
      .select({ id: rt.schema.workspace.id })
      .from(rt.schema.workspace)
      .where(rt.eq(rt.schema.workspace.organizationId, organizationId))
    expect(rows).toHaveLength(1)
  })

  it('creates one workspace when the same request arrives concurrently', async () => {
    const body = { context: { externalRef: `REQ-${generateId()}` } }
    const results = await Promise.all([create(body), create(body), create(body)])

    expect(new Set(results.map((result) => result.workspace.id)).size).toBe(1)
    expect(results.filter((result) => result.created)).toHaveLength(1)
  })

  it('refuses a different request that reuses a reference', async () => {
    const externalRef = `REQ-${generateId()}`
    await create({ context: { externalRef } })

    await expect(create({ name: 'Other name', context: { externalRef } })).rejects.toMatchObject({
      code: 'conflict',
    })
  })

  it('refuses a reference whose workspace was deleted', async () => {
    const externalRef = `REQ-${generateId()}`
    const first = await create({ context: { externalRef } })
    await rt.db
      .update(rt.schema.workspace)
      .set({ archivedAt: new Date() })
      .where(rt.eq(rt.schema.workspace.id, first.workspace.id))

    await expect(create({ context: { externalRef } })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('lets two organizations use the same reference', async () => {
    const externalRef = `REQ-${generateId()}`
    await create({ context: { externalRef } })
    const [otherOwner] = await rt.db
      .select({ userId: rt.schema.member.userId })
      .from(rt.schema.member)
      .where(rt.eq(rt.schema.member.organizationId, otherOrganizationId))
    const other = await rt.createManagedWorkspace.execute({
      principal: { ...organizationKey(), organizationId: otherOrganizationId },
      input: {
        organizationId: otherOrganizationId,
        name: 'Finance analytics',
        ownerUserId: otherOwner.userId,
        context: { externalRef },
      },
    })

    expect(other.created).toBe(true)
  })

  async function readBudget(workspaceId: string) {
    const [row] = await rt.db
      .select()
      .from(rt.schema.workspaceUsageBudget)
      .where(rt.eq(rt.schema.workspaceUsageBudget.workspaceId, workspaceId))
    return row
  }

  it('sets the requested credit budget with the workspace and counts it in the request', async () => {
    const body = { creditLimit: 5000, context: { externalRef: `REQ-${generateId()}` } }
    const first = await create(body, adminSession())

    expect(await readBudget(first.workspace.id)).toMatchObject({
      organizationId,
      usageLimit: '25',
      setBy: adminId,
    })
    const budgetAudits = await rt.db
      .select({ metadata: rt.schema.auditLog.metadata })
      .from(rt.schema.auditLog)
      .where(
        rt.and(
          rt.eq(rt.schema.auditLog.workspaceId, first.workspace.id),
          rt.eq(rt.schema.auditLog.action, 'workspace.usage_budget_changed')
        )
      )
    expect(budgetAudits).toEqual([
      { metadata: expect.objectContaining({ creditLimit: 5000, previousCreditLimit: null }) },
    ])
    expect(await create(body, adminSession())).toMatchObject({
      created: false,
      workspace: { id: first.workspace.id },
    })
    await expect(create({ ...body, creditLimit: 6000 }, adminSession())).rejects.toMatchObject({
      code: 'conflict',
    })
    await expect(create({ context: body.context }, adminSession())).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(await readBudget(first.workspace.id)).toMatchObject({ usageLimit: '25' })
  })

  it('needs usage-limits:write for an organization key to send a credit budget', async () => {
    await expect(create({ creditLimit: 5000 })).rejects.toMatchObject({
      name: 'OrganizationApiKeyNotPermittedError',
    })
    const rows = await rt.db
      .select({ id: rt.schema.workspace.id })
      .from(rt.schema.workspace)
      .where(rt.eq(rt.schema.workspace.organizationId, organizationId))
    expect(rows).toHaveLength(0)

    const created = await create(
      { creditLimit: 5000 },
      organizationKey(['workspaces:create', 'usage-limits:write'])
    )
    expect(await readBudget(created.workspace.id)).toMatchObject({ usageLimit: '25', setBy: null })
  })

  it('refuses an owner outside the organization', async () => {
    await expect(create({ ownerUserId: outsiderId })).rejects.toMatchObject({
      code: 'validation',
    })
  })

  it('refuses the default group and another organization’s group', async () => {
    await expect(create({ permissionGroupId: defaultGroupId })).rejects.toMatchObject({
      code: 'validation',
    })
    await expect(create({ permissionGroupId: foreignGroupId })).rejects.toMatchObject({
      code: 'validation',
    })
    const rows = await rt.db
      .select({ id: rt.schema.workspace.id })
      .from(rt.schema.workspace)
      .where(rt.eq(rt.schema.workspace.organizationId, organizationId))
    expect(rows).toHaveLength(0)
  })

  it('refuses an organization key without the scope, and a key of another organization', async () => {
    await expect(create({}, organizationKey(['org-members:read']))).rejects.toMatchObject({
      name: 'OrganizationApiKeyNotPermittedError',
    })
    await expect(
      create({}, { ...organizationKey(), organizationId: otherOrganizationId })
    ).rejects.toMatchObject({ name: 'OrganizationApiKeyNotPermittedError' })
  })

  it('accepts an organization admin’s session and refuses a member’s', async () => {
    expect((await create({}, adminSession())).created).toBe(true)
    await expect(
      create({}, { kind: 'session', userId: memberId, sessionId: generateId() })
    ).rejects.toMatchObject({ detailCode: 'ORGANIZATION_ADMIN_REQUIRED' })
  })

  it('still returns a repeated request’s workspace after the plan lapses', async () => {
    const body = { context: { externalRef: `REQ-${generateId()}` } }
    const first = await create(body)
    await rt.db
      .update(rt.schema.subscription)
      .set({ status: 'canceled' })
      .where(rt.eq(rt.schema.subscription.referenceId, organizationId))

    expect((await create(body)).workspace.id).toBe(first.workspace.id)
  })

  it('refuses a permission group on a Team plan and creates nothing', async () => {
    await rt.db
      .update(rt.schema.subscription)
      .set({ plan: 'team', metadata: { plan: 'team', referenceId: organizationId, seats: 10 } })
      .where(rt.eq(rt.schema.subscription.referenceId, organizationId))

    await expect(create({ permissionGroupId: groupId })).rejects.toMatchObject({
      detailCode: 'ENTERPRISE_PLAN_REQUIRED',
    })
    const rows = await rt.db
      .select({ id: rt.schema.workspace.id })
      .from(rt.schema.workspace)
      .where(rt.eq(rt.schema.workspace.organizationId, organizationId))
    expect(rows).toHaveLength(0)
    expect((await create({})).created).toBe(true)
  })

  it('refuses an organization without a Team or Enterprise plan', async () => {
    await rt.db
      .update(rt.schema.subscription)
      .set({ status: 'canceled' })
      .where(rt.eq(rt.schema.subscription.referenceId, organizationId))

    await expect(create({})).rejects.toMatchObject({ detailCode: 'ORGANIZATION_PLAN_REQUIRED' })
  })

  it('lets only organization owners and admins delete a managed workspace', async () => {
    const { workspace } = await create({})

    const [{ projectId }] = await rt.db
      .select({ projectId: rt.schema.workspace.projectId })
      .from(rt.schema.workspace)
      .where(rt.eq(rt.schema.workspace.id, workspace.id))

    expect(
      await rt.isManagedWorkspaceDeletionRefused(memberId, { workspaceId: workspace.id })
    ).toBe(true)
    expect(await rt.isManagedWorkspaceDeletionRefused(memberId, { projectId })).toBe(true)
    expect(await rt.isManagedWorkspaceDeletionRefused(adminId, { workspaceId: workspace.id })).toBe(
      false
    )
    expect(await rt.isManagedWorkspaceDeletionRefused(adminId, { projectId })).toBe(false)
  })

  it('stops managing a workspace that leaves the organization', async () => {
    const { workspace } = await create({ context: { externalRef: `REQ-${generateId()}` } })

    await rt.detachOrganizationWorkspaces(organizationId)
    /** The detach records its audit after commit without awaiting it; let it land before cleanup. */
    await vi.waitFor(async () => {
      const audits = await rt.db
        .select({
          workspaceId: rt.schema.auditLog.workspaceId,
          metadata: rt.schema.auditLog.metadata,
        })
        .from(rt.schema.auditLog)
        .where(
          rt.and(
            rt.eq(rt.schema.auditLog.organizationId, organizationId),
            rt.eq(rt.schema.auditLog.resourceId, workspace.id),
            rt.eq(rt.schema.auditLog.action, 'workspace.updated')
          )
        )
      expect(audits).toEqual([
        {
          workspaceId: null,
          metadata: expect.objectContaining({ organizationId, workspaceId: workspace.id }),
        },
      ])
    })

    expect(await readWorkspace(workspace.id)).toMatchObject({
      organizationId: null,
      managedByOrganization: false,
      externalRef: null,
      externalRequestFingerprint: null,
    })
    expect(
      await rt.isManagedWorkspaceDeletionRefused(memberId, { workspaceId: workspace.id })
    ).toBe(false)
  })
})
