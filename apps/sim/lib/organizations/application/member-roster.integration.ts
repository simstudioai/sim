/**
 * The organization roster against real PostgreSQL: member workspaces stay out of an admin's
 * workspace access and the roster's sections, an organization without them reads as before, and
 * team workspaces are sent once however many admins the organization has.
 */
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { compareStrings } from '@sim/utils/string'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isHosted: true }))

async function loadRuntime() {
  const [
    { db },
    schema,
    { eq, inArray },
    { readOrganizationRoster },
    { rosterMemberWorkspaceAccess },
  ] = await Promise.all([
    import('@sim/db'),
    import('@sim/db/schema'),
    import('drizzle-orm'),
    import('@/lib/organizations/application/member-roster'),
    import('@/lib/organizations/application/member-roster-schema'),
  ])
  return { db, schema, eq, inArray, readOrganizationRoster, rosterMemberWorkspaceAccess }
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
    rows: Array<{
      name: string
      memberUserId?: string
      retiredAt?: Date
      ownerId?: string
      billedAccountUserId?: string
    }>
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
        ownerId: row.ownerId ?? row.memberUserId ?? ownerId,
        billedAccountUserId: row.billedAccountUserId ?? ownerId,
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
      { id: teamId, name: 'Team', team: { ownerId: adminId, billedAccountUserId: adminId } },
      { id: sharedId, name: "Sharer's Workspace" },
    ])
    const byUser = new Map(
      result.members.map((row) => [
        row.userId,
        rt.rosterMemberWorkspaceAccess(row, result.workspaces),
      ])
    )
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

    const team = { ownerId, billedAccountUserId: ownerId }
    expect([...result.workspaces].sort((a, b) => compareStrings(a.name, b.name))).toEqual([
      { id: alphaId, name: 'Alpha', team },
      { id: betaId, name: 'Beta', team },
    ])
    const byUser = new Map(
      result.members.map((row) => [
        row.userId,
        { ...row, workspaces: rt.rosterMemberWorkspaceAccess(row, result.workspaces) },
      ])
    )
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

  it('sends team workspaces once, not again under every admin, and still derives each admin access', async () => {
    const [ownerId, firstAdminId, memberId, ...laterAdminIds] = await seedUsers([
      'Owner',
      'First Admin',
      'Member',
      ...Array.from({ length: 5 }, (_, index) => `Admin ${index}`),
    ])
    const organizationId = await seedOrganization(true)
    await rt.db.insert(rt.schema.member).values([
      { id: generateId(), organizationId, userId: ownerId, role: 'owner' },
      { id: generateId(), organizationId, userId: firstAdminId, role: 'admin' },
      { id: generateId(), organizationId, userId: memberId, role: 'member' },
    ])
    const teamIds = await seedWorkspaces(
      organizationId,
      ownerId,
      Array.from({ length: 200 }, (_, index) => ({
        name: `Team ${index}`,
        ...(index === 0 && { ownerId: firstAdminId }),
        ...(index === 1 && { billedAccountUserId: firstAdminId }),
      }))
    )
    const [adminOwnedId, adminBilledId, adminGrantedId] = teamIds
    await grant(firstAdminId, adminGrantedId, 'write')
    await grant(memberId, adminGrantedId, 'write')
    const [adminOwnId] = await seedWorkspaces(organizationId, ownerId, [
      { name: "First Admin's Workspace", memberUserId: firstAdminId },
    ])
    await grant(firstAdminId, adminOwnId, 'admin')

    const before = await roster(organizationId, ownerId)
    await rt.db.insert(rt.schema.member).values(
      laterAdminIds.map((userId) => ({
        id: generateId(),
        organizationId,
        userId,
        role: 'admin',
      }))
    )
    const after = await roster(organizationId, ownerId)

    /** Five more admins add five member rows, not five copies of 200 team workspaces. */
    const addedBytes = JSON.stringify(after).length - JSON.stringify(before).length
    expect(addedBytes).toBeLessThan(teamIds.length * 20)
    for (const row of after.members.filter((entry) => entry.isTeamWorkspaceAdmin)) {
      expect(row.workspaces.filter((access) => teamIds.includes(access.workspaceId))).toEqual([])
    }

    const access = (userId: string) => {
      const row = after.members.find((entry) => entry.userId === userId)
      if (!row) throw new Error(`no roster row for ${userId}`)
      return new Map(
        rt
          .rosterMemberWorkspaceAccess(row, after.workspaces)
          .map((entry) => [entry.workspaceId, entry])
      )
    }
    const firstAdmin = access(firstAdminId)
    expect(firstAdmin.size).toBe(teamIds.length + 1)
    expect(firstAdmin.get(adminOwnedId)).toMatchObject({
      roleSource: 'owner',
      isBilledAccount: false,
    })
    expect(firstAdmin.get(adminBilledId)).toMatchObject({
      roleSource: 'org-admin',
      isBilledAccount: true,
    })
    /** The role outranks a lower explicit grant on a team workspace, as before. */
    expect(firstAdmin.get(adminGrantedId)).toMatchObject({
      permission: 'admin',
      roleSource: 'org-admin',
      isBilledAccount: false,
    })
    expect(firstAdmin.get(adminOwnId)).toMatchObject({ permission: 'admin', roleSource: 'owner' })
    const owner = access(ownerId)
    expect(owner.size).toBe(teamIds.length)
    expect(owner.get(teamIds[10])).toMatchObject({ roleSource: 'owner', isBilledAccount: true })
    expect(access(laterAdminIds[0]).get(teamIds[10])).toMatchObject({
      permission: 'admin',
      roleSource: 'org-admin',
      isBilledAccount: false,
    })
    expect([...access(memberId).values()]).toEqual([
      {
        workspaceId: adminGrantedId,
        workspaceName: 'Team 2',
        permission: 'write',
        roleSource: 'explicit',
        isBilledAccount: false,
      },
    ])
  })
})
