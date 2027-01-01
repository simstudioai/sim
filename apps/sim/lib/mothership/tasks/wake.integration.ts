/**
 * The effort a task wake sends the worker, against real PostgreSQL and Redis: the chat row, its
 * stored effort pick, the wake's authorization read, and the transcript append are production
 * code. Only the headless lifecycle, the call to the worker, is replaced, so the test reads the
 * request the wake would have sent.
 */
import {
  mothershipHeadlessLifecycleMock,
  mothershipHeadlessLifecycleMockFns,
} from '@sim/testing/mocks/mothership-headless-lifecycle.mock'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/mothership/request/lifecycle/headless', () => mothershipHeadlessLifecycleMock)

import { db } from '@sim/db'
import { copilotChats, copilotMessages, permissions, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { closeRedisConnection } from '@/lib/core/config/redis'
import { chatPubSub } from '@/lib/mothership/chat-status'
import { runWakeTurn } from '@/lib/mothership/tasks/wake'

const { mockRunHeadlessCopilotLifecycle } = mothershipHeadlessLifecycleMockFns

describe('task wake effort', () => {
  const userId = generateId()
  const workspaceId = generateId()
  const chatIds: string[] = []

  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Task wake effort fixture',
      email: `${userId}@task-wake-effort.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Task wake effort fixture',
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
  })

  afterAll(async () => {
    if (chatIds.length) {
      await db.delete(copilotMessages).where(inArray(copilotMessages.chatId, chatIds))
      await db.delete(copilotChats).where(inArray(copilotChats.id, chatIds))
    }
    await db.delete(permissions).where(eq(permissions.userId, userId))
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, userId))
    chatPubSub.dispose()
    await closeRedisConnection()
  })

  beforeEach(() => {
    mockRunHeadlessCopilotLifecycle.mockReset()
    mockRunHeadlessCopilotLifecycle.mockResolvedValue({
      success: true,
      content: 'Done',
      contentBlocks: [],
    })
  })

  async function chatWith(config: Record<string, unknown> | null) {
    const chatId = generateId()
    chatIds.push(chatId)
    await db
      .insert(copilotChats)
      .values({ id: chatId, userId, workspaceId, type: 'mothership', config })
    return chatId
  }

  /** The worker request of a wake for this chat. */
  async function wakeRequest(chatId: string) {
    await runWakeTurn({
      taskId: generateId(),
      runId: generateId(),
      chatId,
      workspaceId,
      userId,
      status: 'completed',
      summary: 'Timer elapsed',
      message: 'Timer elapsed',
    })
    expect(mockRunHeadlessCopilotLifecycle).toHaveBeenCalledOnce()
    return mockRunHeadlessCopilotLifecycle.mock.calls[0][0] as Record<string, unknown>
  }

  it("sends the chat's stored effort pick, not the deployment default", async () => {
    const payload = await wakeRequest(await chatWith({ effort: 'xhigh' }))
    expect(payload).toMatchObject({ mode: 'agent', effort: 'xhigh' })
    expect(payload).not.toHaveProperty('modelSelection')
  })

  it('sends the default effort for a chat with no pick', async () => {
    const payload = await wakeRequest(await chatWith(null))
    expect(payload).toMatchObject({ mode: 'agent', effort: 'medium' })
  })

  it('wakes a chat an outside sender started with no caller, not as its owner', async () => {
    await wakeRequest(await chatWith({ standIn: true }))
    expect(mockRunHeadlessCopilotLifecycle.mock.calls[0][1]).toMatchObject({
      userPermission: 'read',
      secretActorUserId: null,
      userIsActing: false,
    })
  })

  it("sends a Plan chat's effort and Plan's model, as its typed turns do", async () => {
    const payload = await wakeRequest(await chatWith({ conversationMode: 'plan', effort: 'max' }))
    expect(payload).toMatchObject({
      mode: 'plan',
      effort: 'max',
      modelSelection: { model: 'claude-opus-5-5', fastMode: false },
    })
  })
})
