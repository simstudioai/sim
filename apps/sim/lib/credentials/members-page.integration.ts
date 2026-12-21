import { db } from '@sim/db'
import {
  credential,
  credentialMember,
  member,
  organization,
  permissions,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CursorKey } from '@/lib/api/list-query'
import { resolveCredentialApplicationContext } from '@/lib/credentials/application/context'
import {
  type CredentialMemberView,
  listCredentialMembers,
  listCredentialMembersPage,
} from '@/lib/credentials/members'

/**
 * The keyset page reads its rows from the credential's members and the workspace's and
 * organization's admins rather than from the user table. Walking every page must give exactly the
 * rows, values, and order of the unpaged roster, for every sort and both directory states.
 */
describe('Credential member pages in PostgreSQL', () => {
  const organizationId = generateId()
  const workspaceId = generateId()
  const sharedCredentialId = generateId()
  const personalCredentialId = generateId()
  const domain = `${generateId().toLowerCase()}.credpage.test`

  /**
   * Each user's relation to the credential. Emails and names differ only in a zero-padded number,
   * so PostgreSQL's collation and a code-point sort agree on their order.
   */
  const people = {
    explicitMember: generateId(),
    explicitPending: generateId(),
    explicitAdmin: generateId(),
    workspaceAdmin: generateId(),
    workspaceAdminWithRow: generateId(),
    orgAdminWithoutGrant: generateId(),
    orgOwnerWithGrant: generateId(),
    bystander: generateId(),
    stranger: generateId(),
  }
  const userIds = Object.values(people)
  /** Reverse the numbering against the declaration order so neither sort matches insertion order. */
  const indexOf = (id: string) => String(userIds.length - userIds.indexOf(id)).padStart(2, '0')

  type Row = Pick<
    CredentialMemberView,
    | 'id'
    | 'userId'
    | 'role'
    | 'status'
    | 'joinedAt'
    | 'userName'
    | 'userEmail'
    | 'roleSource'
    | 'explicitAdmin'
  >
  const project = (row: CredentialMemberView): Row => ({
    id: row.id,
    userId: row.userId,
    role: row.role,
    status: row.status,
    joinedAt: row.joinedAt,
    userName: row.userName,
    userEmail: row.userEmail,
    roleSource: row.roleSource,
    explicitAdmin: row.explicitAdmin,
  })

  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      userIds.map((id) => ({
        id,
        name: `Credential member ${indexOf(id)}`,
        email: `m${indexOf(id)}@${domain}`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(organization).values({
      id: organizationId,
      name: 'Credential pages',
      slug: organizationId,
      createdAt: now,
    })
    const roleIn = (id: string) =>
      id === people.orgAdminWithoutGrant
        ? 'admin'
        : id === people.orgOwnerWithGrant
          ? 'owner'
          : 'member'
    await db.insert(member).values(
      userIds
        .filter((id) => id !== people.stranger)
        .map((userId) => ({
          id: generateId(),
          userId,
          organizationId,
          role: roleIn(userId),
          createdAt: now,
        }))
    )
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Credential pages',
      ownerId: people.workspaceAdmin,
      billedAccountUserId: people.workspaceAdmin,
      organizationId,
      workspaceMode: 'organization',
    })
    const grant = (userId: string, permissionType: 'admin' | 'write' | 'read') => ({
      id: generateId(),
      userId,
      entityType: 'workspace' as const,
      entityId: workspaceId,
      permissionType,
    })
    await db
      .insert(permissions)
      .values([
        grant(people.explicitMember, 'read'),
        grant(people.explicitPending, 'write'),
        grant(people.explicitAdmin, 'read'),
        grant(people.workspaceAdmin, 'admin'),
        grant(people.workspaceAdminWithRow, 'admin'),
        grant(people.orgOwnerWithGrant, 'read'),
        grant(people.bystander, 'read'),
      ])
    await db.insert(credential).values([
      {
        id: sharedCredentialId,
        workspaceId,
        type: 'service_account',
        displayName: 'Shared',
        providerId: 'google-service-account',
        createdBy: people.workspaceAdmin,
      },
      {
        id: personalCredentialId,
        workspaceId,
        type: 'env_personal',
        displayName: 'Personal',
        envKey: 'CREDENTIAL_PAGE_TEST',
        envOwnerUserId: people.explicitMember,
        createdBy: people.explicitMember,
      },
    ])
    const membership = (
      credentialId: string,
      userId: string,
      role: 'admin' | 'member',
      status: 'active' | 'pending' = 'active'
    ) => ({
      id: generateId(),
      credentialId,
      userId,
      role,
      status,
      joinedAt: status === 'active' ? now : null,
    })
    await db
      .insert(credentialMember)
      .values([
        membership(sharedCredentialId, people.explicitMember, 'member'),
        membership(sharedCredentialId, people.explicitPending, 'member', 'pending'),
        membership(sharedCredentialId, people.explicitAdmin, 'admin'),
        membership(sharedCredentialId, people.workspaceAdminWithRow, 'member'),
        membership(personalCredentialId, people.explicitMember, 'admin'),
        membership(personalCredentialId, people.bystander, 'member'),
      ])
  })

  afterAll(async () => {
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(inArray(user.id, userIds))
  })

  async function walk(
    credentialId: string,
    options: {
      sortBy: 'email' | 'name'
      sortOrder: 'asc' | 'desc'
      limit: number
      includeInheritedAdmins: boolean
    }
  ) {
    const context = await resolveCredentialApplicationContext({ credentialId })
    const rows: Row[] = []
    let cursorKeys: CursorKey[] | undefined
    for (let page = 0; page <= userIds.length; page++) {
      const result = await listCredentialMembersPage(context, { ...options, cursorKeys })
      expect(result.members.length).toBeLessThanOrEqual(options.limit)
      rows.push(...result.members.map(project))
      if (!result.nextCursorKeys) return rows
      cursorKeys = result.nextCursorKeys
    }
    throw new Error('Pagination did not terminate')
  }

  async function expected(
    credentialId: string,
    sortBy: 'email' | 'name',
    sortOrder: 'asc' | 'desc',
    includeInheritedAdmins: boolean
  ) {
    const context = await resolveCredentialApplicationContext({ credentialId })
    const key = (row: Row) => (sortBy === 'email' ? row.userEmail : row.userName) ?? ''
    const rows = (await listCredentialMembers(context.credential, { includeInheritedAdmins })).map(
      project
    )
    rows.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
    return sortOrder === 'asc' ? rows : rows.reverse()
  }

  const cases = (['email', 'name'] as const).flatMap((sortBy) =>
    (['asc', 'desc'] as const).flatMap((sortOrder) =>
      [true, false].flatMap((includeInheritedAdmins) =>
        [1, 2, 50].map((limit) => ({ sortBy, sortOrder, includeInheritedAdmins, limit }))
      )
    )
  )

  it.each(cases)(
    'walks the shared credential by $sortBy $sortOrder, $limit per page, inherited admins visible: $includeInheritedAdmins',
    async (options) => {
      const rows = await walk(sharedCredentialId, options)
      expect(rows).toEqual(
        await expected(
          sharedCredentialId,
          options.sortBy,
          options.sortOrder,
          options.includeInheritedAdmins
        )
      )
      expect(new Set(rows.map((row) => row.userId)).size).toBe(rows.length)
    }
  )

  it('lists explicit members, workspace admins, and organization admins with their derived standing', async () => {
    const rows = await walk(sharedCredentialId, {
      sortBy: 'email',
      sortOrder: 'asc',
      limit: 50,
      includeInheritedAdmins: true,
    })
    const byUser = new Map(rows.map((row) => [row.userId, row]))
    expect([...byUser.keys()].sort()).toEqual(
      [
        people.explicitMember,
        people.explicitPending,
        people.explicitAdmin,
        people.workspaceAdmin,
        people.workspaceAdminWithRow,
        people.orgAdminWithoutGrant,
        people.orgOwnerWithGrant,
      ].sort()
    )
    expect(byUser.get(people.explicitMember)).toMatchObject({
      role: 'member',
      roleSource: 'explicit',
    })
    expect(byUser.get(people.explicitPending)).toMatchObject({ status: 'pending' })
    expect(byUser.get(people.explicitAdmin)).toMatchObject({ role: 'admin', explicitAdmin: true })
    expect(byUser.get(people.workspaceAdminWithRow)).toMatchObject({
      role: 'admin',
      status: 'active',
      roleSource: 'workspace-admin',
      explicitAdmin: false,
    })
    expect(byUser.get(people.orgAdminWithoutGrant)).toMatchObject({
      id: `workspace-admin-${people.orgAdminWithoutGrant}`,
      roleSource: 'workspace-admin',
      joinedAt: null,
    })
  })

  it('drops organization admins without a grant while the directory is withheld', async () => {
    const rows = await walk(sharedCredentialId, {
      sortBy: 'email',
      sortOrder: 'asc',
      limit: 2,
      includeInheritedAdmins: false,
    })
    const listed = rows.map((row) => row.userId)
    expect(listed).not.toContain(people.orgAdminWithoutGrant)
    expect(listed).toContain(people.orgOwnerWithGrant)
  })

  it('lists only explicit members of a personal credential, with no inherited admins', async () => {
    const rows = await walk(personalCredentialId, {
      sortBy: 'name',
      sortOrder: 'asc',
      limit: 1,
      includeInheritedAdmins: true,
    })
    expect(rows.map((row) => row.userId).sort()).toEqual(
      [people.explicitMember, people.bystander].sort()
    )
    expect(rows.every((row) => row.roleSource === 'explicit')).toBe(true)
    expect(rows).toEqual(await expected(personalCredentialId, 'name', 'asc', true))
  })
})
