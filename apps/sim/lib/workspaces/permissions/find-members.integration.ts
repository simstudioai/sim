import { db } from '@sim/db'
import { member, organization, permissions, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  filterWorkspaceMemberUserIds,
  findWorkspaceMembers,
} from '@/lib/workspaces/permissions/utils'

/** Filtered workspace roster reads against PostgreSQL: the role, user and email filters run in SQL. */
describe('findWorkspaceMembers in PostgreSQL', () => {
  const organizationId = generateId()
  const otherOrganizationId = generateId()
  const workspaceId = generateId()
  const personalWorkspaceId = generateId()
  const ownerId = generateId()
  /** Organization admin with no grant in the workspace. */
  const inheritedAdminId = generateId()
  /** Organization admin whose explicit grant is only `write`: effectively an admin. */
  const grantedOrgAdminId = generateId()
  const writerId = generateId()
  const readerId = generateId()
  /** Holds a grant but belongs to another organization. */
  const outsiderId = generateId()
  /** Belongs to the organization but holds no grant. */
  const bystanderId = generateId()
  const userIds = [
    ownerId,
    inheritedAdminId,
    grantedOrgAdminId,
    writerId,
    readerId,
    outsiderId,
    bystanderId,
  ]
  const emailOf = (id: string) => `${userIds.indexOf(id)}-${id}@find-members.test`

  const idsOf = (rows: Array<{ userId: string }>) => rows.map(({ userId }) => userId).sort()
  const sorted = (ids: string[]) => [...ids].sort()

  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      userIds.map((id) => ({
        id,
        name: `Member ${id}`,
        email: emailOf(id),
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(organization).values([
      { id: organizationId, name: 'Find members', slug: organizationId, createdAt: now },
      { id: otherOrganizationId, name: 'Elsewhere', slug: otherOrganizationId, createdAt: now },
    ])
    const memberRole = (id: string) =>
      id === inheritedAdminId || id === grantedOrgAdminId ? 'admin' : 'member'
    await db.insert(member).values([
      ...[ownerId, inheritedAdminId, grantedOrgAdminId, writerId, readerId, bystanderId].map(
        (userId) => ({
          id: generateId(),
          userId,
          organizationId,
          role: memberRole(userId),
          createdAt: now,
        })
      ),
      {
        id: generateId(),
        userId: outsiderId,
        organizationId: otherOrganizationId,
        role: 'member',
        createdAt: now,
      },
    ])
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Find members',
      ownerId,
      billedAccountUserId: ownerId,
      organizationId,
      workspaceMode: 'organization',
    })
    await insertWorkspaceFixture(db, {
      id: personalWorkspaceId,
      name: 'Personal',
      ownerId: writerId,
      billedAccountUserId: writerId,
      organizationId: null,
      workspaceMode: 'personal',
    })
    const grant = (
      entityId: string,
      userId: string,
      permissionType: 'admin' | 'write' | 'read'
    ) => ({
      id: generateId(),
      userId,
      entityType: 'workspace' as const,
      entityId,
      permissionType,
    })
    await db
      .insert(permissions)
      .values([
        grant(workspaceId, ownerId, 'admin'),
        grant(workspaceId, grantedOrgAdminId, 'write'),
        grant(workspaceId, writerId, 'write'),
        grant(workspaceId, readerId, 'read'),
        grant(workspaceId, outsiderId, 'read'),
        grant(personalWorkspaceId, writerId, 'admin'),
        grant(personalWorkspaceId, outsiderId, 'read'),
      ])
  })

  afterAll(async () => {
    await deleteWorkspaceFixture(db, inArray(workspace.id, [workspaceId, personalWorkspaceId]))
    await db
      .delete(organization)
      .where(inArray(organization.id, [organizationId, otherOrganizationId]))
    await db.delete(user).where(inArray(user.id, userIds))
  })

  it('lists only effective admins, organization admins included with or without a grant', async () => {
    const admins = await findWorkspaceMembers(workspaceId, { permissionTypes: ['admin'] })
    expect(idsOf(admins)).toEqual(sorted([ownerId, inheritedAdminId, grantedOrgAdminId]))
    expect(admins.every((row) => row.permissionType === 'admin')).toBe(true)
    const byId = new Map(admins.map((row) => [row.userId, row]))
    expect(byId.get(inheritedAdminId)).toMatchObject({
      roleSource: 'org-admin',
      hasWorkspaceGrant: false,
    })
    expect(byId.get(grantedOrgAdminId)).toMatchObject({
      roleSource: 'org-admin',
      hasWorkspaceGrant: true,
      isOrgAdmin: true,
    })
    expect(byId.get(ownerId)).toMatchObject({ roleSource: 'owner', isBilledAccount: true })
  })

  it('keeps write members beside admins when both roles are asked for', async () => {
    const editors = await findWorkspaceMembers(workspaceId, { permissionTypes: ['admin', 'write'] })
    expect(idsOf(editors)).toEqual(sorted([ownerId, inheritedAdminId, grantedOrgAdminId, writerId]))
  })

  it('reads an organization admin with a write grant as admin, not write', async () => {
    const writers = await findWorkspaceMembers(workspaceId, { permissionTypes: ['write'] })
    expect(idsOf(writers)).toEqual([writerId])
  })

  it('finds one member by email whatever its case and surrounding space', async () => {
    const [found, ...rest] = await findWorkspaceMembers(workspaceId, {
      email: `  ${emailOf(readerId).toUpperCase()} `,
    })
    expect(rest).toEqual([])
    expect(found).toMatchObject({ userId: readerId, permissionType: 'read' })
    expect(await findWorkspaceMembers(workspaceId, { email: emailOf(bystanderId) })).toEqual([])
  })

  it('reads only the named users, and nothing for an empty list', async () => {
    const rows = await findWorkspaceMembers(workspaceId, {
      userIds: [readerId, inheritedAdminId, bystanderId],
    })
    expect(idsOf(rows)).toEqual(sorted([readerId, inheritedAdminId]))
    expect(await findWorkspaceMembers(workspaceId, { userIds: [] })).toEqual([])
  })

  it('marks grantees outside the organization, or in any organization on a personal workspace, as external', async () => {
    const roster = new Map(
      (await findWorkspaceMembers(workspaceId, {})).map((row) => [row.userId, row.isExternal])
    )
    expect(roster.get(outsiderId)).toBe(true)
    expect(roster.get(readerId)).toBe(false)
    expect(roster.get(inheritedAdminId)).toBe(false)

    const personal = new Map(
      (await findWorkspaceMembers(personalWorkspaceId, {})).map((row) => [
        row.userId,
        row.isExternal,
      ])
    )
    expect(personal.get(writerId)).toBe(false)
    expect(personal.get(outsiderId)).toBe(true)
  })

  it('keeps candidates who are grantees or organization admins, inside a transaction', async () => {
    const kept = await db.transaction((tx) =>
      filterWorkspaceMemberUserIds(
        workspaceId,
        [readerId, inheritedAdminId, bystanderId, generateId(), readerId],
        tx
      )
    )
    expect(sorted([...kept])).toEqual(sorted([readerId, inheritedAdminId]))
    expect(await filterWorkspaceMemberUserIds(workspaceId, [])).toEqual(new Set())
  })

  it('reads nothing for an archived workspace', async () => {
    const archivedId = generateId()
    await insertWorkspaceFixture(db, {
      id: archivedId,
      name: 'Archived',
      ownerId,
      billedAccountUserId: ownerId,
      organizationId,
      workspaceMode: 'organization',
    })
    try {
      await db.update(workspace).set({ archivedAt: new Date() }).where(eq(workspace.id, archivedId))
      expect(await findWorkspaceMembers(archivedId, { permissionTypes: ['admin'] })).toEqual([])
    } finally {
      await deleteWorkspaceFixture(db, eq(workspace.id, archivedId))
    }
  })
})
