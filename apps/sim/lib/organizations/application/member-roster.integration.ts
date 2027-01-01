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
    { eq, inArray, sql },
    { readOrganizationRoster, readOrganizationRosterMember },
    { rosterMemberWorkspaceAccess },
  ] = await Promise.all([
    import('@sim/db'),
    import('@sim/db/schema'),
    import('drizzle-orm'),
    import('@/lib/organizations/application/member-roster'),
    import('@/lib/organizations/application/member-roster-schema'),
  ])
  return {
    db,
    schema,
    eq,
    inArray,
    sql,
    readOrganizationRoster,
    readOrganizationRosterMember,
    rosterMemberWorkspaceAccess,
  }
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
        isOwnMemberWorkspace: true,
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
          isOwnMemberWorkspace: true,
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
  async function rosterPage(
    organizationId: string,
    userId: string,
    page: {
      limit: number
      cursorKeys?: Array<string | number>
      search?: string
      workspaceId?: string
    }
  ) {
    return rt.readOrganizationRoster.execute({
      principal: { kind: 'session', userId, sessionId: generateId() },
      input: { organizationId, ...page },
    })
  }

  /** The roster's order: the name it shows, then email, both by UTF-8 byte like `COLLATE "C"`. */
  const byBytes = (left: string, right: string) =>
    Buffer.compare(Buffer.from(left), Buffer.from(right))
  const byNameThenEmail = (
    left: { name: string; email: string },
    right: { name: string; email: string }
  ) =>
    byBytes(left.name || left.email, right.name || right.email) || byBytes(left.email, right.email)

  /** Every page of the roster, following its cursor, plus whatever `between` does between pages. */
  async function walkRoster(
    organizationId: string,
    userId: string,
    limit: number,
    between: (pageIndex: number) => Promise<void> = async () => {}
  ) {
    const pages = []
    let cursorKeys: Array<string | number> | undefined
    for (let pageIndex = 0; pageIndex < 50; pageIndex++) {
      const page = await rosterPage(organizationId, userId, { limit, cursorKeys })
      pages.push(page)
      if (!page.nextCursorKeys) return pages
      cursorKeys = page.nextCursorKeys
      await between(pageIndex)
    }
    throw new Error('roster paging did not end')
  }

  async function seedPagedOrganization(memberCount: number) {
    const names = Array.from({ length: memberCount }, (_, index) => `Person ${index}`)
    const userIds = await seedUsers(names)
    const [ownerId, adminId, ...memberIds] = userIds
    const organizationId = await seedOrganization(true)
    await rt.db.insert(rt.schema.member).values([
      { id: generateId(), organizationId, userId: ownerId, role: 'owner' },
      { id: generateId(), organizationId, userId: adminId, role: 'admin' },
      ...memberIds.map((userId) => ({
        id: generateId(),
        organizationId,
        userId,
        role: 'member',
      })),
    ])
    const [teamId] = await seedWorkspaces(organizationId, ownerId, [{ name: 'Team' }])
    const externalIds = await seedUsers(['Outside A', 'Outside B'])
    for (const externalId of externalIds) await grant(externalId, teamId, 'write')
    await grant(adminId, teamId, 'write')
    return { organizationId, ownerId, adminId, memberIds, externalIds, teamId }
  }

  it('pages every member and outside collaborator exactly once, in name order', async () => {
    const seeded = await seedPagedOrganization(11)
    const everyone = [seeded.ownerId, seeded.adminId, ...seeded.memberIds, ...seeded.externalIds]

    const pages = await walkRoster(seeded.organizationId, seeded.ownerId, 3)
    const listed = pages.flatMap((page) => page.members)

    expect(pages.length).toBe(Math.ceil(everyone.length / 3))
    expect(pages.every((page) => page.members.length <= 3)).toBe(true)
    expect(listed.map((row) => row.userId).sort()).toEqual([...everyone].sort())
    expect(new Set(listed.map((row) => row.userId)).size).toBe(listed.length)
    expect(listed).toEqual([...listed].sort(byNameThenEmail))
    expect(pages[0].memberTotal).toBe(everyone.length)
    expect(pages[1].memberTotal).toBeUndefined()
    expect(pages[0].viewer).toEqual({ role: 'owner', isRoleDirectoryManaged: false })
    /** Sections ride on the first page; later pages carry only people. */
    expect(pages[0].workspaces.map((row) => row.id)).toEqual([seeded.teamId])
    expect(pages.slice(1).every((page) => page.workspaces.length === 0)).toBe(true)
    /** An admin's team grant stays off their own list on whichever page they land. */
    const admin = listed.find((row) => row.userId === seeded.adminId)
    expect(admin?.workspaces).toEqual([])
    expect(listed.filter((row) => seeded.externalIds.includes(row.userId))).toEqual(
      expect.arrayContaining(
        seeded.externalIds.map((userId) =>
          expect.objectContaining({
            userId,
            role: 'external',
            workspaces: [expect.objectContaining({ workspaceId: seeded.teamId })],
          })
        )
      )
    )
  })

  it('pages names outside the basic plane in the same order the database does', async () => {
    const seeded = await seedPagedOrganization(3)
    // UTF-16 puts the emoji before the full-width letter; UTF-8 bytes, and so the database, do not.
    const wideIds = await seedUsers(['\uFF21lice', '\u{1F600} Alex'])
    await rt.db.insert(rt.schema.member).values(
      wideIds.map((userId) => ({
        id: generateId(),
        organizationId: seeded.organizationId,
        userId,
        role: 'member',
      }))
    )
    const everyone = [
      seeded.ownerId,
      seeded.adminId,
      ...seeded.memberIds,
      ...seeded.externalIds,
      ...wideIds,
    ]
    for (const limit of [1, 2, 3, 4, 5]) {
      const listed = (await walkRoster(seeded.organizationId, seeded.ownerId, limit)).flatMap(
        (page) => page.members
      )
      expect(listed.map((row) => row.userId).sort()).toEqual([...everyone].sort())
      expect(listed).toEqual([...listed].sort(byNameThenEmail))
    }
  })

  it('resumes an old email cursor at the email when the caller is not shown that person', async () => {
    const seeded = await seedPagedOrganization(9)
    // Sorts between members' names, so resuming at this name would differ from resuming at the email.
    const [hiddenId] = await seedUsers(['Person 45'])
    await grant(hiddenId, seeded.teamId, 'write')
    // A digit sorts before every member's name, so resuming at the email lists every member.
    const hidden = { email: `0-${hiddenId}@member-roster.test` }
    await rt.db
      .update(rt.schema.user)
      .set({ email: hidden.email })
      .where(rt.eq(rt.schema.user.id, hiddenId))
    const memberId = seeded.memberIds[0]
    const legacy = await rosterPage(seeded.organizationId, memberId, {
      limit: 50,
      cursorKeys: [hidden.email],
    })
    const atEmail = await rosterPage(seeded.organizationId, memberId, {
      limit: 50,
      cursorKeys: [hidden.email, hidden.email],
    })
    expect(atEmail.members.length).toBeGreaterThan(0)
    expect(legacy.members.map((row) => row.userId)).toEqual(
      atEmail.members.map((row) => row.userId)
    )
  })

  it('keeps its order stable while people join between pages', async () => {
    const seeded = await seedPagedOrganization(9)
    const original = [seeded.ownerId, seeded.adminId, ...seeded.memberIds, ...seeded.externalIds]
    const joined: string[] = []

    const pages = await walkRoster(seeded.organizationId, seeded.ownerId, 2, async () => {
      /** One joiner sorts before every cursor, one after: neither may shift the walk. */
      for (const prefix of ['000', 'zzz']) {
        const id = generateId()
        joined.push(id)
        userIds.push(id)
        await rt.db.insert(rt.schema.user).values({
          id,
          name: `${prefix} Joiner`,
          email: `${prefix}-${id}@member-roster.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        await rt.db.insert(rt.schema.member).values({
          id: generateId(),
          organizationId: seeded.organizationId,
          userId: id,
          role: 'member',
        })
      }
    })
    const listed = pages.flatMap((page) => page.members.map((row) => row.userId))

    expect(new Set(listed).size).toBe(listed.length)
    expect(listed).toEqual(expect.arrayContaining(original))
    const rows = pages.flatMap((page) => page.members)
    expect(rows).toEqual([...rows].sort(byNameThenEmail))
    /** Joiners after the cursor are reached; joiners before it are not replayed. */
    expect(listed.filter((id) => joined.includes(id)).length).toBeGreaterThan(0)
  })

  it('searches people and invitations on the server', async () => {
    const seeded = await seedPagedOrganization(5)
    const [target] = seeded.memberIds
    await rt.db
      .update(rt.schema.user)
      .set({ name: 'Findable Person' })
      .where(rt.eq(rt.schema.user.id, target))

    const page = await rosterPage(seeded.organizationId, seeded.ownerId, {
      limit: 10,
      search: 'findable',
    })

    expect(page.members.map((row) => row.userId)).toEqual([target])
    expect(page.nextCursorKeys).toBeNull()
  })

  it('walks a search across several pages, each person once, and counts the matches', async () => {
    const seeded = await seedPagedOrganization(8)
    const matching = seeded.memberIds.slice(0, 5)
    await rt.db
      .update(rt.schema.user)
      .set({ name: 'Paged Match' })
      .where(rt.inArray(rt.schema.user.id, matching))

    const listed: string[] = []
    let cursorKeys: Array<string | number> | undefined
    let pageCount = 0
    do {
      const page = await rosterPage(seeded.organizationId, seeded.ownerId, {
        limit: 2,
        search: 'paged match',
        cursorKeys,
      })
      if (pageCount === 0) expect(page.memberTotal).toBe(matching.length)
      listed.push(...page.members.map((row) => row.userId))
      cursorKeys = page.nextCursorKeys ?? undefined
      pageCount++
    } while (cursorKeys && pageCount < 10)

    expect(pageCount).toBe(3)
    expect(listed).toHaveLength(matching.length)
    expect([...listed].sort()).toEqual([...matching].sort())
  })

  it('refuses a cursor that does not fit the roster order as a validation error', async () => {
    const seeded = await seedPagedOrganization(2)

    await expect(
      rosterPage(seeded.organizationId, seeded.ownerId, { limit: 2, cursorKeys: [42] })
    ).rejects.toMatchObject({ code: 'validation' })
  })

  it('resumes a cursor from the email-ordered roster after that person', async () => {
    const seeded = await seedPagedOrganization(2)
    const [firstPage] = await walkRoster(seeded.organizationId, seeded.ownerId, 2)
    expect(firstPage.members.map((row) => row.userId)).toEqual(seeded.externalIds)

    const resumed = await rosterPage(seeded.organizationId, seeded.ownerId, {
      limit: 2,
      cursorKeys: [firstPage.members[1].email],
    })

    expect(resumed.members.map((row) => row.userId).sort()).toEqual(
      [seeded.ownerId, seeded.adminId].sort()
    )
  })

  it('resumes a legacy cursor naming someone outside the organization at their email', async () => {
    const seeded = await seedPagedOrganization(2)
    const outsiderId = generateId()
    userIds.push(outsiderId)
    /** Read as a name, `Zzz` sorts after everyone; read as an email, `000-` sorts before them. */
    const outsiderEmail = `000-${outsiderId}@member-roster.test`
    await rt.db.insert(rt.schema.user).values({
      id: outsiderId,
      name: 'Zzz Outsider',
      email: outsiderEmail,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })

    const resumed = await rosterPage(seeded.organizationId, seeded.ownerId, {
      limit: 10,
      cursorKeys: [outsiderEmail],
    })

    expect(resumed.members.map((row) => row.userId).sort()).toEqual(
      [seeded.ownerId, seeded.adminId, ...seeded.externalIds].sort()
    )
  })

  it('names one account per invitation when two accounts fold to its address', async () => {
    const seeded = await seedPagedOrganization(2)
    const shared = `${generateId()}@member-roster.test`
    const [firstId, secondId] = [generateId(), generateId()]
    userIds.push(firstId, secondId)
    await rt.db.insert(rt.schema.user).values([
      {
        id: firstId,
        name: 'First Account',
        email: shared,
        emailVerified: true,
        createdAt: new Date(Date.now() - 60_000),
        updatedAt: new Date(),
      },
      {
        id: secondId,
        name: 'Second Account',
        email: ` ${shared.toUpperCase()}`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ])
    const invitationId = generateId()
    await rt.db.insert(rt.schema.invitation).values({
      id: invitationId,
      organizationId: seeded.organizationId,
      email: shared,
      inviterId: seeded.ownerId,
      role: 'member',
      status: 'pending',
      token: generateId(),
      expiresAt: new Date(Date.now() + 86_400_000),
    })

    const result = await roster(seeded.organizationId, seeded.ownerId)
    const named = result.pendingInvitations.filter((row) => row.id === invitationId)

    expect(named).toEqual([expect.objectContaining({ inviteeName: 'First Account' })])
  })

  it('lists only members, without outsiders or invitations, to a plain member', async () => {
    const seeded = await seedPagedOrganization(4)
    const page = await rosterPage(seeded.organizationId, seeded.memberIds[0], { limit: 50 })

    expect(page.members.map((row) => row.userId).sort()).toEqual(
      [seeded.ownerId, seeded.adminId, ...seeded.memberIds].sort()
    )
    expect(page.members.every((row) => row.workspaces.length === 0)).toBe(true)
    expect(page.pendingInvitations).toEqual([])
    expect(page.workspaces).toEqual([])
    expect(page.memberTotal).toBe(4)
    expect(page.viewer).toEqual({ role: 'member' })
  })

  it('reads without writing: a lapsed invitation is hidden, not expired', async () => {
    const seeded = await seedPagedOrganization(3)
    const lapsedId = generateId()
    await rt.db.insert(rt.schema.invitation).values({
      id: lapsedId,
      organizationId: seeded.organizationId,
      email: `lapsed-${lapsedId}@member-roster.test`,
      inviterId: seeded.ownerId,
      role: 'member',
      status: 'pending',
      token: generateId(),
      expiresAt: new Date(Date.now() - 60_000),
    })
    const rowVersion = async () => {
      const result = await rt.db.execute(
        rt.sql`select xmin::text as version, status from invitation where id = ${lapsedId}`
      )
      return result[0]
    }
    const before = await rowVersion()

    const unpaged = await roster(seeded.organizationId, seeded.ownerId)
    const paged = await rosterPage(seeded.organizationId, seeded.ownerId, { limit: 2 })

    expect(await rowVersion()).toEqual(before)
    expect(before).toMatchObject({ status: 'pending' })
    expect(unpaged.pendingInvitations.map((row) => row.id)).not.toContain(lapsedId)
    expect(paged.pendingInvitations.map((row) => row.id)).not.toContain(lapsedId)
  })

  it('names an invitee whose invitation spells their email with other case and spacing', async () => {
    const seeded = await seedPagedOrganization(2)
    const [inviteeId] = await seedUsers(['Invitee Name'])
    const invitationId = generateId()
    await rt.db.insert(rt.schema.invitation).values({
      id: invitationId,
      organizationId: seeded.organizationId,
      email: ` ${inviteeId.toUpperCase()}@MEMBER-ROSTER.TEST `,
      inviterId: seeded.ownerId,
      role: 'member',
      status: 'pending',
      token: generateId(),
      expiresAt: new Date(Date.now() + 86_400_000),
    })

    const result = await roster(seeded.organizationId, seeded.ownerId)

    expect(result.pendingInvitations.find((row) => row.id === invitationId)).toMatchObject({
      inviteeName: 'Invitee Name',
    })
  })

  async function invite(
    organizationId: string,
    inviterId: string,
    role: 'admin' | 'member',
    grantOn?: string,
    kind: 'organization' | 'workspace' = 'organization'
  ) {
    const id = generateId()
    await rt.db.insert(rt.schema.invitation).values({
      id,
      kind,
      organizationId,
      email: `invite-${id}@member-roster.test`,
      inviterId,
      role,
      status: 'pending',
      token: generateId(),
      expiresAt: new Date(Date.now() + 86_400_000),
    })
    if (grantOn)
      await rt.db.insert(rt.schema.invitationWorkspaceGrant).values({
        id: generateId(),
        invitationId: id,
        workspaceId: grantOn,
        permission: 'read',
      })
    return id
  }

  async function memberDetail(organizationId: string, viewerId: string, userId: string) {
    return rt.readOrganizationRosterMember.execute({
      principal: { kind: 'session', userId: viewerId, sessionId: generateId() },
      input: { organizationId, userId },
    })
  }

  async function seedScopedOrganization() {
    const [ownerId, adminId, grantedId, plainId, outsideInId, outsideOutId] = await seedUsers([
      'Owner',
      'Admin',
      'Granted',
      'Plain',
      'Outside In',
      'Outside Out',
    ])
    const organizationId = await seedOrganization(true)
    await rt.db.insert(rt.schema.member).values([
      { id: generateId(), organizationId, userId: ownerId, role: 'owner' },
      { id: generateId(), organizationId, userId: adminId, role: 'admin' },
      { id: generateId(), organizationId, userId: grantedId, role: 'member' },
      { id: generateId(), organizationId, userId: plainId, role: 'member' },
    ])
    const [teamId, otherTeamId, ownId, retiredId] = await seedWorkspaces(organizationId, ownerId, [
      { name: 'Team' },
      { name: 'Other team' },
      { name: 'Own', memberUserId: grantedId },
      { name: 'Retired', memberUserId: plainId, retiredAt: new Date() },
    ])
    await grant(grantedId, teamId, 'write')
    await grant(grantedId, ownId, 'admin')
    await grant(outsideInId, teamId, 'write')
    await grant(outsideOutId, otherTeamId, 'write')
    await grant(grantedId, retiredId, 'write')
    return {
      organizationId,
      ownerId,
      adminId,
      grantedId,
      plainId,
      outsideInId,
      outsideOutId,
      teamId,
      otherTeamId,
      ownId,
      retiredId,
    }
  }

  it('scopes the roster to one workspace: its grantees, and owners and admins on team workspaces only', async () => {
    const seeded = await seedScopedOrganization()
    const adminInviteId = await invite(seeded.organizationId, seeded.ownerId, 'admin')
    const teamInviteId = await invite(
      seeded.organizationId,
      seeded.ownerId,
      'member',
      seeded.teamId
    )
    await invite(seeded.organizationId, seeded.ownerId, 'member', seeded.otherTeamId)
    /** Inviting an admin through another workspace still makes them admin of this one. */
    const workspaceAdminInviteId = await invite(
      seeded.organizationId,
      seeded.ownerId,
      'admin',
      seeded.otherTeamId,
      'workspace'
    )
    const listed = (page: { members: Array<{ userId: string }> }) =>
      page.members.map((row) => row.userId).sort()

    const team = await rosterPage(seeded.organizationId, seeded.ownerId, {
      limit: 50,
      workspaceId: seeded.teamId,
    })
    const own = await rosterPage(seeded.organizationId, seeded.ownerId, {
      limit: 50,
      workspaceId: seeded.ownId,
    })

    expect(listed(team)).toEqual(
      [seeded.ownerId, seeded.adminId, seeded.grantedId, seeded.outsideInId].sort()
    )
    expect(team.workspaces).toEqual([
      {
        id: seeded.teamId,
        name: 'Team',
        team: { ownerId: seeded.ownerId, billedAccountUserId: seeded.ownerId },
      },
    ])
    expect(team.pendingInvitations.map((row) => row.id).sort()).toEqual(
      [adminInviteId, teamInviteId, workspaceAdminInviteId].sort()
    )
    expect(team.memberTotal).toBeUndefined()
    expect(listed(own)).toEqual([seeded.grantedId])
    expect(own.workspaces).toEqual([{ id: seeded.ownId, name: 'Own' }])
    expect(own.pendingInvitations).toEqual([])
  })

  it('refuses a workspace scope to a plain member', async () => {
    const seeded = await seedScopedOrganization()

    await expect(
      rosterPage(seeded.organizationId, seeded.plainId, { limit: 50, workspaceId: seeded.teamId })
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('lists the collaborators who keep access to a retired member workspace', async () => {
    const seeded = await seedScopedOrganization()

    const retired = await rosterPage(seeded.organizationId, seeded.ownerId, {
      limit: 50,
      workspaceId: seeded.retiredId,
    })

    expect(retired.members.map((row) => row.userId)).toEqual([seeded.grantedId])
    expect(retired.workspaces).toEqual([{ id: seeded.retiredId, name: 'Retired' }])
  })

  it('walks a workspace-scoped roster across pages, each person once', async () => {
    const seeded = await seedPagedOrganization(5)
    const pages = []
    let cursorKeys: Array<string | number> | undefined
    do {
      const page = await rosterPage(seeded.organizationId, seeded.ownerId, {
        limit: 3,
        cursorKeys,
        workspaceId: seeded.teamId,
      })
      pages.push(page)
      cursorKeys = page.nextCursorKeys ?? undefined
    } while (cursorKeys && pages.length < 10)

    const listed = pages.flatMap((page) => page.members.map((row) => row.userId))
    expect(pages).toHaveLength(2)
    expect(listed).toHaveLength(new Set(listed).size)
    expect([...listed].sort()).toEqual(
      [seeded.ownerId, seeded.adminId, ...seeded.externalIds].sort()
    )
  })

  it('reads one person with every workspace they can open, as the roster would show them', async () => {
    const seeded = await seedScopedOrganization()

    const admin = await memberDetail(seeded.organizationId, seeded.ownerId, seeded.adminId)
    const granted = await memberDetail(seeded.organizationId, seeded.ownerId, seeded.grantedId)

    expect(admin.member).toMatchObject({ userId: seeded.adminId, role: 'admin' })
    expect(admin.workspaces.map((row) => [row.workspaceName, row.roleSource])).toEqual([
      ['Other team', 'org-admin'],
      ['Team', 'org-admin'],
    ])
    expect(admin.teamWorkspaces.map((row) => row.id).sort()).toEqual(
      [seeded.teamId, seeded.otherTeamId].sort()
    )
    expect(granted.workspaces.map((row) => [row.workspaceName, row.permission])).toEqual([
      ['Own', 'admin'],
      ['Retired', 'write'],
      ['Team', 'write'],
    ])
    await expect(
      memberDetail(seeded.organizationId, seeded.ownerId, generateId())
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(
      memberDetail(seeded.organizationId, seeded.plainId, seeded.outsideInId)
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(
      memberDetail(seeded.organizationId, seeded.ownerId, seeded.outsideInId)
    ).resolves.toMatchObject({ member: { role: 'external' } })
  })
})
