/**
 * The organization workspace directory against real PostgreSQL at the size an organization with
 * member workspaces reaches: one member workspace per member, beside its team, managed and
 * retired workspaces.
 */
import { db } from '@sim/db'
import { member, organization, project, user, workspace } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { listOrganizationWorkspaceRecords } from '@/lib/organizations/queries'

const MEMBER_COUNT = 2000
const PAGE_SIZE = 50

const organizationId = generateId()
const ownerId = generateId()
const memberIds = Array.from({ length: MEMBER_COUNT }, () => generateId())
const leaverId = generateId()
const deletedLeaverId = generateId()
const memberWorkspaceIds = memberIds.map(() => generateId())
const teamWorkspaceIds = [generateId(), generateId(), generateId()]
const managedWorkspaceId = generateId()
const retiredWorkspaceId = generateId()
const retiredDeletedMemberWorkspaceId = generateId()
const allWorkspaceIds = [
  ...memberWorkspaceIds,
  ...teamWorkspaceIds,
  managedWorkspaceId,
  retiredWorkspaceId,
  retiredDeletedMemberWorkspaceId,
]

function userRow(id: string) {
  return {
    id,
    name: `Directory member ${id}`,
    email: `${id}@workspace-directory.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  }
}

async function list(options: Partial<Parameters<typeof listOrganizationWorkspaceRecords>[1]>) {
  return listOrganizationWorkspaceRecords(organizationId, {
    sortBy: 'name',
    sortOrder: 'asc',
    limit: 100,
    ...options,
  })
}

/** Every page of a filter, walked with the cursor each page hands back. */
async function walk(options: Partial<Parameters<typeof listOrganizationWorkspaceRecords>[1]>) {
  const ids: string[] = []
  let cursorKeys: Parameters<typeof listOrganizationWorkspaceRecords>[1]['cursorKeys']
  do {
    const page = await list({ ...options, limit: PAGE_SIZE, cursorKeys })
    ids.push(...page.data.map((row) => row.id))
    cursorKeys = page.nextCursorKeys ?? undefined
  } while (cursorKeys)
  return ids
}

beforeAll(async () => {
  await db.insert(user).values([ownerId, ...memberIds, leaverId, deletedLeaverId].map(userRow))
  await db.insert(organization).values({
    id: organizationId,
    name: 'Workspace directory',
    slug: organizationId,
    memberWorkspacesEnabled: true,
  })
  await db.insert(member).values(
    [ownerId, ...memberIds].map((userId, index) => ({
      id: generateId(),
      organizationId,
      userId,
      role: index === 0 ? 'owner' : 'member',
    }))
  )
  const workspaceRows = [
    ...memberIds.map((memberUserId, index) => ({
      id: memberWorkspaceIds[index],
      name: `Member ${String(index).padStart(4, '0')}`,
      ownerId: memberUserId,
      memberUserId,
    })),
    ...teamWorkspaceIds.map((id, index) => ({ id, name: `Team ${index}`, ownerId })),
    { id: managedWorkspaceId, name: 'Managed', ownerId, managedByOrganization: true },
    {
      id: retiredWorkspaceId,
      name: 'Retired',
      ownerId,
      memberUserId: leaverId,
      retiredAt: new Date('2026-11-01T00:00:00.000Z'),
    },
    {
      id: retiredDeletedMemberWorkspaceId,
      name: 'Retired, member deleted',
      ownerId,
      memberUserId: deletedLeaverId,
      retiredAt: new Date('2026-10-01T00:00:00.000Z'),
    },
  ]
  await db.insert(project).values(
    workspaceRows.map((row) => ({
      id: row.id,
      name: 'Workspace directory',
      ownerId,
      organizationId,
    }))
  )
  await db.insert(workspace).values(
    workspaceRows.map((row) => ({
      ...row,
      projectId: row.id,
      organizationId,
      billedAccountUserId: ownerId,
      workspaceMode: 'organization' as const,
    }))
  )
  /** Deleting the account clears `member_user_id`; the workspace is owned by someone else. */
  await db.delete(user).where(eq(user.id, deletedLeaverId))
}, 120_000)

afterAll(async () => {
  await db.delete(workspace).where(inArray(workspace.id, allWorkspaceIds))
  await db.delete(project).where(inArray(project.id, allWorkspaceIds))
  await db.delete(member).where(eq(member.organizationId, organizationId))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, [ownerId, ...memberIds, leaverId]))
}, 60_000)

describe('organization workspace directory in PostgreSQL', () => {
  it('returns exactly the workspaces of each kind and status', async () => {
    const ids = async (options: Parameters<typeof list>[0]) =>
      (await list(options)).data.map((row) => row.id).sort()
    expect(await ids({ kind: 'team' })).toEqual([...teamWorkspaceIds].sort())
    expect(await ids({ kind: 'managed' })).toEqual([managedWorkspaceId])
    expect(await ids({ status: 'retired' })).toEqual(
      [retiredWorkspaceId, retiredDeletedMemberWorkspaceId].sort()
    )
    expect(await ids({ kind: 'team', status: 'retired' })).toEqual([])
    expect((await walk({ kind: 'member' })).sort()).toEqual(
      [...memberWorkspaceIds, retiredWorkspaceId, retiredDeletedMemberWorkspaceId].sort()
    )
    expect((await walk({ status: 'active' })).sort()).toEqual(
      [...memberWorkspaceIds, ...teamWorkspaceIds, managedWorkspaceId].sort()
    )
    expect(await ids({ memberUserId: memberIds[1234] })).toEqual([memberWorkspaceIds[1234]])
  })

  it('finds a member workspace by its member email', async () => {
    const { data } = await list({ search: `${memberIds[1717]}@workspace-directory` })
    expect(data).toEqual([
      {
        id: memberWorkspaceIds[1717],
        name: 'Member 1717',
        kind: 'member',
        retiredAt: null,
        deletesAt: null,
        archivedAt: null,
        member: {
          userId: memberIds[1717],
          name: `Directory member ${memberIds[1717]}`,
          email: `${memberIds[1717]}@workspace-directory.test`,
        },
      },
    ])
  })

  it('walks every member workspace exactly once in keyset pages', async () => {
    const ids = await walk({ kind: 'member', status: 'active' })
    expect(ids).toHaveLength(MEMBER_COUNT)
    expect(new Set(ids)).toEqual(new Set(memberWorkspaceIds))
    const byId = await walk({ kind: 'member', status: 'active', sortBy: 'id', sortOrder: 'desc' })
    expect(byId).toHaveLength(MEMBER_COUNT)
    expect(new Set(byId)).toEqual(new Set(memberWorkspaceIds))
  })

  it('keeps a retired workspace whose member was deleted a member workspace', async () => {
    const { data } = await list({ search: 'member deleted' })
    expect(data).toEqual([
      {
        id: retiredDeletedMemberWorkspaceId,
        name: 'Retired, member deleted',
        kind: 'member',
        retiredAt: new Date('2026-10-01T00:00:00.000Z'),
        deletesAt: new Date('2026-12-30T00:00:00.000Z'),
        archivedAt: null,
        member: null,
      },
    ])
    expect((await list({ kind: 'team' })).data.map((row) => row.id)).not.toContain(
      retiredDeletedMemberWorkspaceId
    )
  })

  it('orders retired workspaces oldest first, as the retired list reads them', async () => {
    const first = await list({ sortBy: 'retiredAt', status: 'retired', limit: 1 })
    expect(first.data.map((row) => row.id)).toEqual([retiredDeletedMemberWorkspaceId])
    const second = await list({
      sortBy: 'retiredAt',
      status: 'retired',
      limit: 1,
      cursorKeys: first.nextCursorKeys ?? undefined,
    })
    expect(second.data.map((row) => row.id)).toEqual([retiredWorkspaceId])
    expect(second.nextCursorKeys).toBeNull()
  })
})
