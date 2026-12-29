import { db } from '@sim/db'
import { copilotChats, permissions, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isStandInChat, markStandInChat } from '@/lib/mothership/chat/stand-in'
import type { SimControlRequest } from '@/lib/mothership/generated/sim-transport'
import { executeSimControl } from '@/lib/mothership/transport/control'

const userId = generateId()
const workspaceId = generateId()

async function chat(config: Record<string, unknown> | null) {
  const [row] = await db
    .insert(copilotChats)
    .values({ userId, workspaceId, type: 'mothership', model: 'test', config })
    .returning({ id: copilotChats.id })
  if (!row) throw new Error('Chat fixture was not created')
  return row.id
}

describe('stand-in chats', () => {
  beforeAll(async () => {
    await db.insert(user).values({
      id: userId,
      name: 'Stand-in fixture',
      email: `${userId}@stand-in.invalid`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      ownerId: userId,
      billedAccountUserId: userId,
      name: 'Stand-in workspace',
    })
    await db.insert(permissions).values({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'admin',
    })
  })

  afterAll(async () => {
    await db.delete(copilotChats).where(eq(copilotChats.userId, userId))
    await db.delete(permissions).where(eq(permissions.userId, userId))
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, userId))
  })

  it("keeps a person's own chat theirs until a stand-in turn runs in it, then for good", async () => {
    const own = await chat({ conversationMode: 'agent' })
    expect(await isStandInChat(own)).toBe(false)

    await markStandInChat(own)
    await markStandInChat(own)
    expect(await isStandInChat(own)).toBe(true)
    const [stored] = await db
      .select({ config: copilotChats.config })
      .from(copilotChats)
      .where(eq(copilotChats.id, own))
    expect(stored?.config).toEqual({ conversationMode: 'agent', standIn: true })
  })

  it('treats benchmark and missing chats as stand-ins, and a Search chat as its person', async () => {
    expect(
      await isStandInChat(await chat({ benchmark: { id: 'b', operatorUserId: userId } }))
    ).toBe(true)
    expect(await isStandInChat(await chat({ surface: 'search_mcp' }))).toBe(false)
    expect(await isStandInChat(await chat(null))).toBe(false)
    expect(await isStandInChat(generateId())).toBe(true)
  })

  it.each<[string, (chatId: string) => SimControlRequest['operation']]>([
    ['other chats', (chatId) => ({ kind: 'recall_chats', input: { chatId, limit: 10 } })],
    ['private memory', (chatId) => ({ kind: 'memory_scope', input: { chatId } })],
    [
      'personal notes',
      () => ({
        kind: 'memory_notes_access',
        input: { target: { scope: 'personal' }, action: 'read' },
      }),
    ],
    [
      'workspace notes, which carry private ones',
      () => ({
        kind: 'memory_notes_access',
        input: { target: { scope: 'workspace', workspaceId }, action: 'read' },
      }),
    ],
  ])("gives the worker the owner's %s only in the owner's chat", async (_case, operation) => {
    const chatId = await chat({ conversationMode: 'agent' })
    const ask = () =>
      executeSimControl({
        id: generateId(),
        expiresAt: Date.now() + 60_000,
        scope: { userId, workspaceId, chatId },
        operation: operation(chatId),
      })
    expect((await ask()).status).toBe(200)

    await markStandInChat(chatId)

    expect((await ask()).status).toBe(403)
  })
})
