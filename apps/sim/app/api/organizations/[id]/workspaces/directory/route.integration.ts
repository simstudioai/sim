/**
 * The organization Workspaces page's reads against real PostgreSQL, through the routes it calls:
 * the workspace directory by group, search and member, and the member search its Transfer picker
 * uses.
 */
import { db } from '@sim/db'
import { member, organization, project, user, workspace } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({ user: { id: state.userId }, session: { id: 'session-fixture' } }),
}))

import { readOrganizationMemberWorkspacePresence } from '@/lib/organizations/queries'
import { GET as listMembers } from '@/app/api/organizations/[id]/members/route'
import { GET as listDirectory } from '@/app/api/organizations/[id]/workspaces/directory/route'

const DAY_MS = 24 * 60 * 60 * 1000
const RETENTION_MS = 90 * DAY_MS

const organizationId = generateId()
const adminId = generateId()
const memberId = generateId()
const otherMemberId = generateId()
const leaverId = generateId()
const earlierLeaverId = generateId()
const teamWorkspaceId = generateId()
/** Named past the 512 characters a cursor was once capped at, and first in name order. */
const longNamedWorkspaceId = generateId()
const LONG_NAME = `A${'x'.repeat(600)}`
const managedWorkspaceId = generateId()
const memberWorkspaceId = generateId()
const otherMemberWorkspaceId = generateId()
const retiredWorkspaceId = generateId()
const earlierRetiredWorkspaceId = generateId()
const workspaceIds = [
  teamWorkspaceId,
  longNamedWorkspaceId,
  managedWorkspaceId,
  memberWorkspaceId,
  otherMemberWorkspaceId,
  retiredWorkspaceId,
  earlierRetiredWorkspaceId,
]
const userIds = [adminId, memberId, otherMemberId, leaverId, earlierLeaverId]
/** Member workspaces turned off, with only a departed member's retired workspace left. */
const retiredOnlyOrganizationId = generateId()
const retiredOnlyWorkspaceId = generateId()
const retiredAt = new Date('2026-11-01T00:00:00.000Z')
const earlierRetiredAt = new Date('2026-10-01T00:00:00.000Z')

function emailOf(userId: string) {
  return `${userId}@workspace-directory-route.test`
}

type Handler = (
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) => Promise<Response>

async function call(handler: unknown, userId: string, path: string, query: Record<string, string>) {
  state.userId = userId
  const url = new URL(`http://localhost:3000/api/organizations/${organizationId}/${path}`)
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
  const response = await (handler as Handler)(new NextRequest(url), {
    params: Promise.resolve({ id: organizationId }),
  })
  return { status: response.status, body: await response.json() }
}

const directory = (query: Record<string, string>, userId = adminId) =>
  call(listDirectory, userId, 'workspaces/directory', query)

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    userIds.map((id, index) => ({
      id,
      name: `Directory person ${index}`,
      email: emailOf(id),
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values({
    id: organizationId,
    name: 'Workspace directory route',
    slug: organizationId,
    memberWorkspacesEnabled: true,
  })
  await db.insert(member).values(
    [
      { userId: adminId, role: 'owner' },
      { userId: memberId, role: 'member' },
      { userId: otherMemberId, role: 'member' },
    ].map((row) => ({ id: generateId(), organizationId, ...row }))
  )
  const rows = [
    { id: teamWorkspaceId, name: 'Team', ownerId: adminId },
    { id: longNamedWorkspaceId, name: LONG_NAME, ownerId: adminId },
    { id: managedWorkspaceId, name: 'Managed', ownerId: adminId, managedByOrganization: true },
    { id: memberWorkspaceId, name: 'Member A', ownerId: memberId, memberUserId: memberId },
    {
      id: otherMemberWorkspaceId,
      name: 'Member B',
      ownerId: otherMemberId,
      memberUserId: otherMemberId,
    },
    {
      id: retiredWorkspaceId,
      name: 'Retired later',
      ownerId: adminId,
      memberUserId: leaverId,
      retiredAt,
    },
    {
      id: earlierRetiredWorkspaceId,
      name: 'Retired earlier',
      ownerId: adminId,
      memberUserId: earlierLeaverId,
      retiredAt: earlierRetiredAt,
    },
  ]
  await db
    .insert(project)
    .values(
      rows.map((row) => ({ id: row.id, name: 'Directory', ownerId: adminId, organizationId }))
    )
  await db.insert(workspace).values(
    rows.map((row) => ({
      ...row,
      projectId: row.id,
      organizationId,
      billedAccountUserId: adminId,
      workspaceMode: 'organization' as const,
    }))
  )
  await db.insert(organization).values({
    id: retiredOnlyOrganizationId,
    name: 'Retired only',
    slug: retiredOnlyOrganizationId,
  })
  await db.insert(project).values({
    id: retiredOnlyWorkspaceId,
    name: 'Directory',
    ownerId: adminId,
    organizationId: retiredOnlyOrganizationId,
  })
  await db.insert(workspace).values({
    id: retiredOnlyWorkspaceId,
    name: 'Retired only',
    ownerId: adminId,
    memberUserId: leaverId,
    retiredAt,
    projectId: retiredOnlyWorkspaceId,
    organizationId: retiredOnlyOrganizationId,
    billedAccountUserId: adminId,
    workspaceMode: 'organization' as const,
  })
}, 60_000)

afterAll(async () => {
  const allWorkspaceIds = [...workspaceIds, retiredOnlyWorkspaceId]
  await db.delete(workspace).where(inArray(workspace.id, allWorkspaceIds))
  await db.delete(project).where(inArray(project.id, allWorkspaceIds))
  await db.delete(member).where(eq(member.organizationId, organizationId))
  await db
    .delete(organization)
    .where(inArray(organization.id, [organizationId, retiredOnlyOrganizationId]))
  await db.delete(user).where(inArray(user.id, userIds))
}, 60_000)

describe('organization workspace directory route in PostgreSQL', () => {
  it('lists workspaces only for organization admins', async () => {
    expect((await directory({}, memberId)).status).toBe(403)
    expect((await directory({ group: 'retired' }, memberId)).status).toBe(403)
    expect((await directory({})).status).toBe(200)
  })

  it('lists team and managed workspaces in Team, and never a member workspace', async () => {
    const { body } = await directory({ group: 'team' })
    expect(
      body.workspaces.map(({ id, kind }: { id: string; kind: string }) => ({ id, kind }))
    ).toEqual([
      { id: longNamedWorkspaceId, kind: 'team' },
      { id: managedWorkspaceId, kind: 'managed' },
      { id: teamWorkspaceId, kind: 'team' },
    ])
  })

  it('lists active member workspaces in Member, with whose each one is', async () => {
    const { body } = await directory({ group: 'member' })
    expect(body.workspaces.map(({ id }: { id: string }) => id)).toEqual([
      memberWorkspaceId,
      otherMemberWorkspaceId,
    ])
    expect(body.workspaces[0].member).toEqual({
      userId: memberId,
      name: 'Directory person 1',
      email: emailOf(memberId),
    })
  })

  it('finds a member workspace by its member email, and by member', async () => {
    const byEmail = await directory({ group: 'member', search: emailOf(otherMemberId) })
    expect(byEmail.body.workspaces.map(({ id }: { id: string }) => id)).toEqual([
      otherMemberWorkspaceId,
    ])
    expect((await directory({ group: 'team', search: emailOf(otherMemberId) })).body).toEqual({
      workspaces: [],
      nextCursor: null,
    })
    const byMember = await directory({ group: 'member', memberUserId: memberId, limit: '1' })
    expect(byMember.body.workspaces.map(({ id }: { id: string }) => id)).toEqual([
      memberWorkspaceId,
    ])
  })

  it('pages retired workspaces oldest first, with when each one is deleted', async () => {
    const first = await directory({ group: 'retired', limit: '1' })
    expect(first.body.workspaces).toMatchObject([
      {
        id: earlierRetiredWorkspaceId,
        retiredAt: earlierRetiredAt.toISOString(),
        deletesAt: new Date(earlierRetiredAt.getTime() + RETENTION_MS).toISOString(),
      },
    ])
    expect(first.body.nextCursor).toEqual(expect.any(String))

    const second = await directory({ group: 'retired', limit: '1', cursor: first.body.nextCursor })
    expect(second.body.workspaces.map(({ id }: { id: string }) => id)).toEqual([retiredWorkspaceId])
    expect(second.body.nextCursor).toBeNull()
  })

  it('pages deleted workspaces by when they were deleted, newest first', async () => {
    /** Deleted in the opposite order to a retirement-ordered list, so the two cannot agree. */
    const deletions = [
      { id: earlierRetiredWorkspaceId, archivedAt: new Date('2026-12-01T00:00:00.000Z') },
      { id: retiredWorkspaceId, archivedAt: new Date('2026-12-02T00:00:00.000Z') },
    ]
    for (const { id, archivedAt } of deletions)
      await db.update(workspace).set({ archivedAt }).where(eq(workspace.id, id))
    try {
      const first = await directory({ group: 'deleted', limit: '1' })
      expect(first.body.workspaces).toMatchObject([
        { id: retiredWorkspaceId, deletedAt: '2026-12-02T00:00:00.000Z' },
      ])
      const cursor = first.body.nextCursor
      const second = await directory({ group: 'deleted', limit: '1', cursor })
      expect(second.body.workspaces).toMatchObject([{ id: earlierRetiredWorkspaceId }])
      expect(second.body.nextCursor).toBeNull()
    } finally {
      await db
        .update(workspace)
        .set({ archivedAt: null })
        .where(inArray(workspace.id, [retiredWorkspaceId, earlierRetiredWorkspaceId]))
    }
  })

  it('resumes after a workspace whose name makes a long cursor', async () => {
    const first = await directory({ group: 'team', limit: '1' })
    expect(first.body.nextCursor.length).toBeGreaterThan(512)
    const second = await directory({ group: 'team', limit: '1', cursor: first.body.nextCursor })
    expect(second.status).toBe(200)
    expect(second.body.workspaces.map(({ id }: { id: string }) => id)).toEqual([managedWorkspaceId])
  })

  it('refuses a cursor from another group, even one in the same order', async () => {
    const team = await directory({ group: 'team', limit: '1' })
    expect(team.body.nextCursor).toEqual(expect.any(String))
    const member = await directory({ group: 'member', limit: '1', cursor: team.body.nextCursor })
    expect(member.status).toBe(400)
  })
})

describe('organization member search route in PostgreSQL', () => {
  it('finds members by email on the server, counting only the matches', async () => {
    const { status, body } = await call(listMembers, adminId, 'members', {
      search: emailOf(otherMemberId),
    })
    expect(status).toBe(200)
    expect(body.data.map(({ userId }: { userId: string }) => userId)).toEqual([otherMemberId])
    expect(body.pagination).toMatchObject({ total: 1, hasMore: false })
  })
})

describe('member workspace presence in PostgreSQL', () => {
  it('counts a deleted retired workspace as present, and one archived unretired as neither', async () => {
    const only = eq(workspace.id, retiredOnlyWorkspaceId)
    const presence = () => readOrganizationMemberWorkspacePresence(retiredOnlyOrganizationId)
    await db.update(workspace).set({ archivedAt: new Date() }).where(only)
    try {
      expect(await presence()).toEqual({ any: true, active: false })
      await db.update(workspace).set({ retiredAt: null }).where(only)
      expect(await presence()).toEqual({ any: false, active: false })
    } finally {
      await db.update(workspace).set({ archivedAt: null, retiredAt }).where(only)
    }
  })

  it('tells an organization with only retired member workspaces from one with active ones', async () => {
    expect(await readOrganizationMemberWorkspacePresence(organizationId)).toEqual({
      any: true,
      active: true,
    })
    expect(await readOrganizationMemberWorkspacePresence(retiredOnlyOrganizationId)).toEqual({
      any: true,
      active: false,
    })
    expect(await readOrganizationMemberWorkspacePresence(generateId())).toEqual({
      any: false,
      active: false,
    })
  })
})
