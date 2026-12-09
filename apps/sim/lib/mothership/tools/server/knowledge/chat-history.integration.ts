/**
 * The organization Assistant's `list_my_chat_history` against real Postgres: the delegation is
 * bound to the member's own private Assistant chat, refused outside Assistant mode, and refused
 * when the organization has no Search.
 */
import { db } from '@sim/db'
import { copilotChats, copilotMessages, member, organization, user } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

const searchAvailable = vi.hoisted(() => ({ value: true }))
vi.mock('@/lib/knowledge/access/availability', async (importOriginal) => {
  const { OrchestrationError } = await import('@/lib/core/orchestration/types')
  return {
    ...(await importOriginal<typeof import('@/lib/knowledge/access/availability')>()),
    requireOrganizationSearchAvailable: async () => {
      if (!searchAvailable.value)
        throw new OrchestrationError('forbidden', 'Search is not enabled for this organization')
    },
  }
})

import { listMyChatHistoryServerTool } from '@/lib/mothership/tools/server/knowledge/chat-history'

const org = generateId()
const memberId = generateId()
const memberChat = generateId()

function turn(requestMode = 'assistant') {
  return {
    userId: memberId,
    organizationId: org,
    chatId: memberChat,
    toolCallId: generateId(),
    copilotToolExecution: true,
    requestMode,
  }
}

function listHistory(requestMode?: string) {
  return listMyChatHistoryServerTool.execute(
    { startDate: '2026-11-01T00:00:00Z', endDate: '2026-11-08T00:00:00Z' },
    turn(requestMode)
  )
}

beforeAll(async () => {
  await db
    .insert(organization)
    .values({ id: org, slug: org, name: 'Assistant history fixture', createdAt: new Date() })
  await db.insert(user).values({
    id: memberId,
    name: 'History Member',
    email: `${memberId}@example.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db
    .insert(member)
    .values({ id: generateId(), organizationId: org, userId: memberId, role: 'member' })
  await db
    .insert(copilotChats)
    .values({ id: memberChat, userId: memberId, organizationId: org, type: 'mothership' })
  await db.insert(copilotMessages).values({
    chatId: memberChat,
    messageId: generateId(),
    role: 'user',
    content: { content: 'what changed this week?' },
    seq: 1,
    createdAt: new Date('2026-11-02T10:00:00Z'),
  })
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, org))
  await db.delete(user).where(inArray(user.id, [memberId]))
})

it("lists the member's own questions in an Assistant conversation", async () => {
  const result = await listHistory()
  expect(result).toMatchObject({
    success: true,
    data: { questions: [{ question: 'what changed this week?' }] },
  })
})

it('refuses outside Assistant mode', async () => {
  expect(await listHistory('agent')).toEqual({
    success: false,
    message: expect.stringContaining('only in organization Assistant conversations'),
  })
})

it('refuses an organization without Search', async () => {
  searchAvailable.value = false
  try {
    expect(await listHistory()).toEqual({
      success: false,
      message: expect.stringContaining('Search is not enabled'),
    })
  } finally {
    searchAvailable.value = true
  }
})
