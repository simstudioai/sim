/**
 * The chat list behind the desktop tray against real PostgreSQL: a `limit` returns the most
 * recently updated chats the caller may see, `workspaceOnly` drops chats outside a workspace before
 * the limit, and leaving both out returns every chat.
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
import { copilotChats, permissions, user, workflow, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { GET } from '@/app/api/copilot/chats/route'

const userId = generateId()
const workspaceId = generateId()
/** A workspace the caller has no access to. */
const closedWorkspaceId = generateId()
/** Visible chats in the caller's workspace, newest first. */
const inWorkspace: string[] = []
/** Visible chats outside any workspace, newest first and newer than every workspace chat. */
const noWorkspace: string[] = []
let hidden = ''
/** The oldest visible chat: a workflow chat with no workspace of its own. */
let workflowChat = ''
/** A chat in the caller's workspace about a workflow in a workspace they cannot open. */
let closedWorkflowChat = ''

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
    const insert = async (scope: string | null, minutesAgo: number[]) => {
      const rows = await db
        .insert(copilotChats)
        .values(
          minutesAgo.map((ago) => ({
            userId,
            workspaceId: scope,
            type: 'mothership' as const,
            updatedAt: at(ago),
          }))
        )
        .returning({ id: copilotChats.id })
      return rows.map((row) => row.id)
    }
    noWorkspace.push(...(await insert(null, [1, 2, 3])))
    inWorkspace.push(...(await insert(workspaceId, [4, 5, 6, 7])))
    const [openWorkflowId, closedWorkflowId] = [generateId(), generateId()]
    await db.insert(workflow).values(
      [
        [openWorkflowId, workspaceId],
        [closedWorkflowId, closedWorkspaceId],
      ].map(([id, inWorkspaceId]) => ({
        id,
        workspaceId: inWorkspaceId,
        userId,
        name: 'Chat list fixture',
        lastSynced: now,
        createdAt: now,
        updatedAt: now,
      }))
    )
    const [open, closedWorkflow] = await db
      .insert(copilotChats)
      .values([
        { userId, workflowId: openWorkflowId, type: 'copilot', updatedAt: at(8) },
        {
          userId,
          workflowId: closedWorkflowId,
          workspaceId,
          type: 'copilot',
          updatedAt: at(9),
        },
      ])
      .returning({ id: copilotChats.id })
    workflowChat = open?.id ?? ''
    closedWorkflowChat = closedWorkflow?.id ?? ''
  })

  afterAll(async () => {
    await db.delete(copilotChats).where(eq(copilotChats.userId, userId))
    await db.delete(workflow).where(eq(workflow.userId, userId))
    await deleteWorkspaceFixture(db, inArray(workspace.id, [workspaceId, closedWorkspaceId]))
    await db.delete(user).where(eq(user.id, userId))
  })

  it('returns every visible chat, newest first, without a limit', async () => {
    const { status, body } = await list()
    expect(status).toBe(200)
    /** A workflow chat is judged by its workflow's workspace, not the one stored on the chat. */
    expect(ids(body)).toEqual([...noWorkspace, ...inWorkspace, workflowChat])
    expect(ids(body)).not.toContain(closedWorkflowChat)
  })

  it('returns the most recently updated visible chats up to the limit', async () => {
    const { status, body } = await list('?limit=2')
    expect(status).toBe(200)
    expect(ids(body)).toEqual(noWorkspace.slice(0, 2))
    expect(ids(body)).not.toContain(hidden)
  })

  it('drops chats outside a workspace before the limit when asked for workspace chats only', async () => {
    const { status, body } = await list('?limit=2&workspaceOnly=true')
    expect(status).toBe(200)
    expect(ids(body)).toEqual(inWorkspace.slice(0, 2))
  })
})
