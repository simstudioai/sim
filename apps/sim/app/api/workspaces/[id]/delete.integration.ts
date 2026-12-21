/**
 * Deleting a workspace through `DELETE /api/workspaces/[id]` against real PostgreSQL: the guard
 * that keeps a user from deleting their only workspace counts only their own memberships, so an
 * organization admin can archive an unused workspace they are not a member of.
 */
import { db } from '@sim/db'
import { member, organization, permissions, project, user, workspace } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({ user: { id: state.userId }, session: { id: 'session-fixture' } }),
}))

import { DELETE as deleteWorkspace } from '@/app/api/workspaces/[id]/route'

const organizationId = generateId()
/** An organization admin whose one explicit membership is their own workspace. */
const adminId = generateId()
const ownerId = generateId()
/** A user outside any organization with a single workspace. */
const soloId = generateId()
const userIds = [adminId, ownerId, soloId]

const adminWorkspaceId = generateId()
const unusedWorkspaceId = generateId()
const soloWorkspaceId = generateId()
const workspaceIds = [adminWorkspaceId, unusedWorkspaceId, soloWorkspaceId]

async function seedWorkspace(id: string, userId: string, inOrganization: boolean) {
  await db.insert(project).values({
    id,
    name: 'Delete guard',
    ownerId: userId,
    organizationId: inOrganization ? organizationId : null,
  })
  await db.insert(workspace).values({
    id,
    name: `Delete guard ${id}`,
    ownerId: userId,
    projectId: id,
    organizationId: inOrganization ? organizationId : null,
    billedAccountUserId: userId,
    ...(inOrganization ? { workspaceMode: 'organization' as const } : {}),
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId,
    entityType: 'workspace',
    entityId: id,
    permissionType: 'admin',
  })
}

async function remove(userId: string, workspaceId: string) {
  state.userId = userId
  const response = await deleteWorkspace(
    new NextRequest(`http://localhost:3000/api/workspaces/${workspaceId}`, {
      method: 'DELETE',
      body: '{}',
    }),
    { params: Promise.resolve({ id: workspaceId }) }
  )
  return { status: response.status, body: await response.json() }
}

async function archivedAt(workspaceId: string) {
  const [row] = await db
    .select({ archivedAt: workspace.archivedAt })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
  return row?.archivedAt ?? null
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    userIds.map((id) => ({
      id,
      name: 'Delete guard',
      email: `${id}@delete-guard.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values({ id: organizationId, name: 'Guard', slug: organizationId })
  await db.insert(member).values([
    { id: generateId(), organizationId, userId: ownerId, role: 'owner' },
    { id: generateId(), organizationId, userId: adminId, role: 'admin' },
  ])
  await seedWorkspace(adminWorkspaceId, adminId, true)
  await seedWorkspace(unusedWorkspaceId, ownerId, true)
  await seedWorkspace(soloWorkspaceId, soloId, false)
}, 60_000)

afterAll(async () => {
  await db.delete(workspace).where(inArray(workspace.id, workspaceIds))
  await db.delete(project).where(inArray(project.id, workspaceIds))
  await db.delete(member).where(eq(member.organizationId, organizationId))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, userIds))
}, 60_000)

describe('deleting a workspace', () => {
  it('lets an organization admin with one membership delete a workspace they are not in', async () => {
    expect(await remove(adminId, unusedWorkspaceId)).toEqual({
      status: 200,
      body: { success: true },
    })
    expect(await archivedAt(unusedWorkspaceId)).not.toBeNull()
    expect(await archivedAt(adminWorkspaceId)).toBeNull()
  })

  it('still refuses to delete the only workspace the caller is a member of', async () => {
    expect(await remove(soloId, soloWorkspaceId)).toEqual({
      status: 400,
      body: { error: 'Cannot delete the only workspace' },
    })
    expect(await archivedAt(soloWorkspaceId)).toBeNull()
  })
})
