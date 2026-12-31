/**
 * The table settings PATCH against real PostgreSQL: a lock change, a rename and a move in one
 * request commit together or not at all, so a refused rename leaves no lock change behind.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const { sessionUser } = vi.hoisted(() => ({ sessionUser: { id: '' } }))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({ user: { id: sessionUser.id }, session: { id: 'session-1' } }),
}))

import { db } from '@sim/db'
import { permissions, user, userTableDefinitions, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { tableEventsMock } from '@sim/testing/mocks/table-events.mock'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'

vi.mock('@/lib/table/events', () => tableEventsMock)

import { PATCH } from '@/app/api/table/[tableId]/route'

const userId = generateId()
const workspaceId = generateId()
const tableId = generateId()

describe('PATCH /api/table/[tableId] in PostgreSQL', () => {
  beforeAll(async () => {
    sessionUser.id = userId
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Table settings fixture',
      email: `${userId}@fixture.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Table settings fixture',
      ownerId: userId,
      billedAccountUserId: userId,
    })
    await db.insert(permissions).values({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'admin',
    })
    const schema = { columns: [{ id: 'name', name: 'name', type: 'string' }] }
    await db.insert(userTableDefinitions).values([
      { id: tableId, workspaceId, name: 'Alpha', createdBy: userId, schema },
      { id: generateId(), workspaceId, name: 'Beta', createdBy: userId, schema },
    ])
  })

  afterAll(async () => {
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, userId))
  })

  it('leaves the locks unchanged when the rename in the same request is refused', async () => {
    const response = await PATCH(
      createMockRequest({
        method: 'PATCH',
        url: `http://localhost:3000/api/table/${tableId}`,
        body: { workspaceId, locks: { schemaLocked: true }, name: 'Beta' },
      }),
      { params: Promise.resolve({ tableId }) }
    )

    expect(response.status).toBe(409)
    const [stored] = await db
      .select({ name: userTableDefinitions.name, schemaLocked: userTableDefinitions.schemaLocked })
      .from(userTableDefinitions)
      .where(eq(userTableDefinitions.id, tableId))
    expect(stored).toEqual({ name: 'Alpha', schemaLocked: false })
  })
})
