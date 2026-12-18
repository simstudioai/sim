/**
 * The chat list behind the desktop tray against real PostgreSQL: a `limit` returns the most
 * recently updated chats the caller may see, and leaving it out returns every one of them.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const { sessionUser } = vi.hoisted(() => ({ sessionUser: { id: '' } }))
vi.mock('@/lib/mothership/request/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mothership/request/http')>()),
  authenticateCopilotRequestSessionOnly: async () => ({
    userId: sessionUser.id,
    isAuthenticated: true,
  }),
}))

import { db } from '@sim/db'
import { copilotChats, permissions, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { GET } from '@/app/api/copilot/chats/route'

const userId = generateId()
const workspaceId = generateId()
/** A workspace the caller has no access to. */
const closedWorkspaceId = generateId()
/** Visible chats, newest first. */
const visible: string[] = []
let hidden = ''

async function list(query = '') {
  const response = await GET(new NextRequest(`http://localhost/api/copilot/chats${query}`), {
    params: Promise.resolve({}),
  })
  return { status: response.status, body: await response.json() }
}

const ids = (body: { chats: Array<{ id: string }> }) => body.chats.map(({ id }) => id)

describe('GET /api/copilot/chats in PostgreSQL', () => {
  beforeAll(async () => {
    sessionUser.id = userId
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Chat list fixture',
      email: `${userId}@fixture.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    for (const id of [workspaceId, closedWorkspaceId]) {
      await insertWorkspaceFixture(db, {
        id,
        name: 'Chat list fixture',
        ownerId: userId,
        billedAccountUserId: userId,
      })
    }
    await db.insert(permissions).values({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'admin',
    })
    const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000)
    const [closed] = await db
      .insert(copilotChats)
      .values({ userId, workspaceId: closedWorkspaceId, type: 'mothership', updatedAt: at(0) })
      .returning({ id: copilotChats.id })
    hidden = closed?.id ?? ''
    const rows = await db
      .insert(copilotChats)
      .values(
        [1, 2, 3, 4].map((minutesAgo) => ({
          userId,
          workspaceId,
          type: 'mothership' as const,
          updatedAt: at(minutesAgo),
        }))
      )
      .returning({ id: copilotChats.id })
    visible.push(...rows.map((row) => row.id))
  })

  afterAll(async () => {
    await db.delete(copilotChats).where(eq(copilotChats.userId, userId))
    await deleteWorkspaceFixture(db, inArray(workspace.id, [workspaceId, closedWorkspaceId]))
    await db.delete(user).where(eq(user.id, userId))
  })

  it('returns every visible chat, newest first, without a limit', async () => {
    const { status, body } = await list()
    expect(status).toBe(200)
    expect(ids(body)).toEqual(visible)
  })

  it('returns the most recently updated visible chats up to the limit', async () => {
    const { status, body } = await list('?limit=2')
    expect(status).toBe(200)
    expect(ids(body)).toEqual(visible.slice(0, 2))
    expect(ids(body)).not.toContain(hidden)
  })
})
