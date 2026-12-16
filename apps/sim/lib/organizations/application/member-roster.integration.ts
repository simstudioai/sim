/**
 * The organization roster against real PostgreSQL: member workspaces stay out of an admin's
 * workspace access and the roster's sections, and an organization without them reads as before.
 */
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { compareStrings } from '@sim/utils/string'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isHosted: true }))

async function loadRuntime() {
  const [{ db }, schema, { eq, inArray }, { readOrganizationRoster }] = await Promise.all([
    import('@sim/db'),
    import('@sim/db/schema'),
    import('drizzle-orm'),
    import('@/lib/organizations/application/member-roster'),
  ])
  return { db, schema, eq, inArray, readOrganizationRoster }
}

describe('organization roster with member workspaces in PostgreSQL', () => {
  let rt: Awaited<ReturnType<typeof loadRuntime>>
  const userIds: string[] = []
  const organizationIds: string[] = []
  const workspaceIds: string[] = []

  beforeAll(async () => {
    rt = await loadRuntime()
  }, 30_000)

  afterAll(async () => {
    const { db, schema, inArray } = rt
    await db
      .delete(schema.invitation)
      .where(inArray(schema.invitation.organizationId, organizationIds))
    await db.delete(schema.workspace).where(inArray(schema.workspace.id, workspaceIds))
    await db.delete(schema.project).where(inArray(schema.project.id, workspaceIds))
    await db.delete(schema.member).where(inArray(schema.member.organizationId, organizationIds))
    await db.delete(schema.organization).where(inArray(schema.organization.id, organizationIds))
    await db.delete(schema.user).where(inArray(schema.user.id, userIds))
  })

  async function seedUsers(names: string[]) {
    const ids = names.map(() => generateId())
    userIds.push(...ids)
    await rt.db.insert(rt.schema.user).values(
      ids.map((id, index) => ({
        id,
        name: names[index],
        email: `${id}@member-roster.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      }))
    )
    return ids
  }

  async function seedOrganization(memberWorkspacesEnabled: boolean) {
    const id = generateId()
    organizationIds.push(id)
    await rt.db
      .insert(rt.schema.organization)
      .values({ id, name: 'Roster', slug: id, memberWorkspacesEnabled })
    return id
  }

  async function seedWorkspaces(
    organizationId: string,
    ownerId: string,
    rows: Array<{ name: string; memberUserId?: string; retiredAt?: Date }>
  ) {
    const ids = rows.map(() => generateId())
    workspaceIds.push(...ids)
    await rt.db
      .insert(rt.schema.project)
      .values(ids.map((id) => ({ id, name: 'Roster', ownerId, organizationId })))
    await rt.db.insert(rt.schema.workspace).values(
      rows.map((row, index) => ({
        ...row,
        id: ids[index],
        projectId: ids[index],
        ownerId: row.memberUserId ?? ownerId,
        billedAccountUserId: ownerId,
        organizationId,
        workspaceMode: 'organization' as const,
      }))
    )
    return ids
  }

  async function grant(userId: string, workspaceId: string, permissionType: 'admin' | 'write') {
    await rt.db.insert(rt.schema.permissions).values({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType,
    })
  }

  async function roster(organizationId: string, userId: string) {
    return rt.readOrganizationRoster.execute({
      principal: { kind: 'session', userId, sessionId: generateId() },
      input: { organizationId },
    })
  }

  it('gives an admin no entry and the roster no section per unshared member workspace', async () => {
    const [adminId, memberId, leaverId, sharerId] = await seedUsers([
      'Admin',
      'Member',
      'Leaver',
      'Sharer',
    ])
    const organizationId = await seedOrganization(true)
    await rt.db.insert(rt.schema.member).values([
      { id: generateId(), organizationId, userId: adminId, role: 'admin' },
      { id: generateId(), organizationId, userId: memberId, role: 'member' },
      { id: generateId(), organizationId, userId: sharerId, role: 'member' },
    ])
    const [teamId, adminOwnId, memberOwnId, , sharedId] = await seedWorkspaces(
      organizationId,
      adminId,
      [
        { name: 'Team' },
        { name: "Admin's Workspace", memberUserId: adminId },
        { name: "Member's Workspace", memberUserId: memberId },
        { name: "Leaver's Workspace", memberUserId: leaverId, retiredAt: new Date() },
        { name: "Sharer's Workspace", memberUserId: sharerId },
      ]
    )
    await grant(adminId, adminOwnId, 'admin')
    await grant(memberId, memberOwnId, 'admin')
    await grant(sharerId, sharedId, 'admin')
    await grant(memberId, sharedId, 'write')

    const result = await roster(organizationId, adminId)

    /** Only the member workspace shared with someone else gets a section. */
    expect(result.workspaces).toEqual([
      { id: teamId, name: 'Team' },
      { id: sharedId, name: "Sharer's Workspace" },
    ])
    const byUser = new Map(result.members.map((row) => [row.userId, row.workspaces]))
    expect(byUser.get(adminId)).toEqual([
      {
        workspaceId: teamId,
        workspaceName: 'Team',
        permission: 'admin',
        roleSource: 'owner',
        isBilledAccount: true,
      },
      {
        workspaceId: adminOwnId,
        workspaceName: "Admin's Workspace",
        permission: 'admin',
        roleSource: 'owner',
        isBilledAccount: true,
      },
    ])
    expect(byUser.get(memberId)).toEqual(
      expect.arrayContaining([
        {
          workspaceId: memberOwnId,
          workspaceName: "Member's Workspace",
          permission: 'admin',
          roleSource: 'owner',
          isBilledAccount: false,
        },
        {
          workspaceId: sharedId,
          workspaceName: "Sharer's Workspace",
          permission: 'write',
          roleSource: 'explicit',
          isBilledAccount: false,
        },
      ])
    )
    expect(byUser.get(memberId)).toHaveLength(2)
  })

  it('reads an organization without member workspaces exactly as before', async () => {
    const [ownerId, memberId, externalId] = await seedUsers(['Owner', 'Member', 'External'])
    const organizationId = await seedOrganization(false)
    await rt.db.insert(rt.schema.member).values([
      { id: generateId(), organizationId, userId: ownerId, role: 'owner' },
      { id: generateId(), organizationId, userId: memberId, role: 'member' },
    ])
    const [alphaId, betaId] = await seedWorkspaces(organizationId, ownerId, [
      { name: 'Alpha' },
      { name: 'Beta' },
    ])
    await grant(memberId, betaId, 'write')
    await grant(externalId, alphaId, 'write')
    const invitationId = generateId()
    await rt.db.insert(rt.schema.invitation).values({
      id: invitationId,
      organizationId,
      email: 'invitee@member-roster.test',
      inviterId: ownerId,
      role: 'member',
      status: 'pending',
      token: generateId(),
      expiresAt: new Date(Date.now() + 86_400_000),
    })
    await rt.db.insert(rt.schema.invitationWorkspaceGrant).values({
      id: generateId(),
      invitationId,
      workspaceId: alphaId,
      permission: 'read',
    })

    const result = await roster(organizationId, ownerId)

    expect([...result.workspaces].sort((a, b) => compareStrings(a.name, b.name))).toEqual([
      { id: alphaId, name: 'Alpha' },
      { id: betaId, name: 'Beta' },
    ])
    const byUser = new Map(result.members.map((row) => [row.userId, row]))
    const ownerAccess = (workspaceId: string, workspaceName: string) => ({
      workspaceId,
      workspaceName,
      permission: 'admin',
      roleSource: 'owner',
      isBilledAccount: true,
    })
    expect(
      [...(byUser.get(ownerId)?.workspaces ?? [])].sort((a, b) =>
        compareStrings(a.workspaceName, b.workspaceName)
      )
    ).toEqual([ownerAccess(alphaId, 'Alpha'), ownerAccess(betaId, 'Beta')])
    expect(byUser.get(memberId)?.workspaces).toEqual([
      {
        workspaceId: betaId,
        workspaceName: 'Beta',
        permission: 'write',
        roleSource: 'explicit',
        isBilledAccount: false,
      },
    ])
    expect(byUser.get(externalId)).toMatchObject({
      role: 'external',
      workspaces: [
        {
          workspaceId: alphaId,
          workspaceName: 'Alpha',
          permission: 'write',
          roleSource: 'explicit',
          isBilledAccount: false,
        },
      ],
    })
    expect(result.pendingInvitations).toMatchObject([
      {
        id: invitationId,
        workspaces: [
          {
            workspaceId: alphaId,
            workspaceName: 'Alpha',
            permission: 'read',
            roleSource: 'explicit',
            isBilledAccount: false,
          },
        ],
      },
    ])
  })
})
