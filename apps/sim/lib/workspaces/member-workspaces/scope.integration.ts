/**
 * What an organization admin's own workspace lists show against real PostgreSQL: other members'
 * member workspaces only while recently opened, and Copilot's inventory reaching the rest only
 * when asked for one.
 */
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isHosted: true }))

async function loadRuntime() {
  const [
    { db },
    schema,
    { eq, inArray, sql },
    { listAccessibleWorkspaceRowsForUser },
    { recordWorkspaceVisitRecord },
    { listOrganizationWorkspaces },
  ] = await Promise.all([
    import('@sim/db'),
    import('@sim/db/schema'),
    import('drizzle-orm'),
    import('@/lib/workspaces/utils'),
    import('@/lib/workspaces/visits'),
    import('@/lib/workspaces/application/list-organization-workspaces'),
  ])
  return {
    db,
    schema,
    eq,
    inArray,
    sql,
    listAccessibleWorkspaceRowsForUser,
    recordWorkspaceVisitRecord,
    listOrganizationWorkspaces,
  }
}

describe("an organization admin's own workspace lists in PostgreSQL", () => {
  let rt: Awaited<ReturnType<typeof loadRuntime>>
  const organizationId = generateId()
  const adminId = generateId()
  const memberIds = [generateId(), generateId(), generateId()]
  const teamWorkspaceId = generateId()
  const memberWorkspaceIds = memberIds.map(() => generateId())
  const [staleVisitId, freshVisitId, unvisitedId] = memberWorkspaceIds
  const foreignOrganizationId = generateId()
  const foreignWorkspaceId = generateId()
  const workspaceIds = [teamWorkspaceId, ...memberWorkspaceIds, foreignWorkspaceId]

  beforeAll(async () => {
    rt = await loadRuntime()
    const { db, schema, sql } = rt
    await db.insert(schema.user).values(
      [adminId, ...memberIds].map((id, index) => ({
        id,
        name: index === 0 ? 'Admin' : `Member ${index}`,
        email: `${id}@admin-workspace-lists.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      }))
    )
    await db.insert(schema.organization).values({
      id: organizationId,
      name: 'Admin workspace lists',
      slug: organizationId,
      memberWorkspacesEnabled: true,
    })
    await db.insert(schema.member).values([
      { id: generateId(), organizationId, userId: adminId, role: 'admin' },
      ...memberIds.map((userId) => ({
        id: generateId(),
        organizationId,
        userId,
        role: 'member',
      })),
    ])
    const rows = [
      { id: teamWorkspaceId, name: 'Team', ownerId: adminId, memberUserId: null },
      ...memberIds.map((userId, index) => ({
        id: memberWorkspaceIds[index],
        name: `Member workspace ${index}`,
        ownerId: userId,
        memberUserId: userId,
      })),
    ]
    await db
      .insert(schema.project)
      .values(rows.map((row) => ({ id: row.id, name: 'Lists', ownerId: adminId, organizationId })))
    await db.insert(schema.workspace).values(
      rows.map((row) => ({
        ...row,
        projectId: row.id,
        organizationId,
        billedAccountUserId: adminId,
        workspaceMode: 'organization' as const,
      }))
    )
    await db.insert(schema.permissions).values(
      rows.map((row) => ({
        id: generateId(),
        userId: row.ownerId,
        entityType: 'workspace',
        entityId: row.id,
        permissionType: 'admin' as const,
      }))
    )
    /** A workspace of another organization the admin holds a grant on. */
    await db
      .insert(schema.organization)
      .values({ id: foreignOrganizationId, name: 'Other', slug: foreignOrganizationId })
    await db.insert(schema.project).values({
      id: foreignWorkspaceId,
      name: 'Other',
      ownerId: adminId,
      organizationId: foreignOrganizationId,
    })
    await db.insert(schema.workspace).values({
      id: foreignWorkspaceId,
      name: 'Member workspace elsewhere',
      ownerId: adminId,
      projectId: foreignWorkspaceId,
      organizationId: foreignOrganizationId,
      billedAccountUserId: adminId,
      workspaceMode: 'organization' as const,
    })
    await db.insert(schema.permissions).values({
      id: generateId(),
      userId: adminId,
      entityType: 'workspace',
      entityId: foreignWorkspaceId,
      permissionType: 'admin' as const,
    })
    await db.insert(schema.workspaceVisit).values([
      { userId: adminId, workspaceId: staleVisitId, visitedAt: sql`now() - interval '31 days'` },
      { userId: adminId, workspaceId: freshVisitId },
    ])
  }, 30_000)

  afterAll(async () => {
    const { db, schema, eq, inArray } = rt
    await db.delete(schema.workspace).where(inArray(schema.workspace.id, workspaceIds))
    await db.delete(schema.project).where(inArray(schema.project.id, workspaceIds))
    await db.delete(schema.member).where(eq(schema.member.organizationId, organizationId))
    await db
      .delete(schema.organization)
      .where(inArray(schema.organization.id, [organizationId, foreignOrganizationId]))
    await db.delete(schema.user).where(inArray(schema.user.id, [adminId, ...memberIds]))
  })

  async function switcherIds() {
    const rows = await rt.listAccessibleWorkspaceRowsForUser(adminId, 'active', undefined, {
      omitDerivedMemberWorkspaces: true,
    })
    return rows.map((row) => row.workspace.id)
  }

  async function inventory(
    userId: string,
    input: { query?: string; workspaceId?: string; limit?: number } = {}
  ) {
    const { workspaces } = await rt.listOrganizationWorkspaces.execute({
      principal: { kind: 'session', userId, sessionId: generateId() },
      input: { organizationId, limit: 12, ...input },
    })
    return workspaces
  }

  it('drops a member workspace last opened over 30 days ago and lists it again once opened', async () => {
    const listed = await switcherIds()
    expect(listed).toEqual(expect.arrayContaining([teamWorkspaceId, freshVisitId]))
    expect(listed).not.toContain(staleVisitId)
    expect(listed).not.toContain(unvisitedId)

    const pinId = generateId()
    await rt.db.insert(rt.schema.pinnedItem).values({
      id: pinId,
      userId: adminId,
      workspaceId: staleVisitId,
      resourceType: 'workspace',
      resourceId: staleVisitId,
    })
    expect(await switcherIds()).toContain(staleVisitId)
    await rt.db.delete(rt.schema.pinnedItem).where(rt.eq(rt.schema.pinnedItem.id, pinId))
    expect(await switcherIds()).not.toContain(staleVisitId)

    await rt.recordWorkspaceVisitRecord(adminId, staleVisitId)
    expect(await switcherIds()).toContain(staleVisitId)
  })

  it("gives Copilot the admin's listed set by default and any member workspace by search", async () => {
    const listed = (await inventory(adminId)).map((workspace) => workspace.id)
    expect(listed).toEqual(expect.arrayContaining([teamWorkspaceId, freshVisitId]))
    expect(listed).not.toContain(unvisitedId)

    expect(await inventory(adminId, { query: 'member workspace 2' })).toMatchObject([
      { id: unvisitedId, name: 'Member workspace 2', role: 'admin' },
    ])
    expect(await inventory(adminId, { query: `${memberIds[2]}@admin-workspace` })).toMatchObject([
      { id: unvisitedId },
    ])
    expect(await inventory(adminId, { workspaceId: foreignWorkspaceId })).toEqual([])
    expect(await inventory(adminId, { query: 'elsewhere' })).toEqual([])
  })

  it('leaves a member Copilot inventory at their own grants, searched or not', async () => {
    const memberId = memberIds[0]
    expect((await inventory(memberId)).map((workspace) => workspace.id)).toEqual([staleVisitId])
    expect(await inventory(memberId, { query: 'member workspace 2' })).toEqual([])
    /** Their own member workspace is found by its name, never by who it belongs to. */
    expect(await inventory(memberId, { query: `${memberId}@admin-workspace` })).toEqual([])
  })
})
