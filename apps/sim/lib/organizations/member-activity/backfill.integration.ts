/**
 * The adoption backfill against real PostgreSQL: it counts what the live recorder counts (a
 * person's own questions under the mode they were asked in, Search MCP calls that were not rate
 * limited), each forked copy of a question once, never a steer sent into a running turn, inbox
 * email (forked or not) or automated turns, only the day asked for, and the same rows when run
 * again.
 */
import { db } from '@sim/db'
import {
  copilotChats,
  copilotMessages,
  member,
  mothershipInboxTask,
  organization,
  organizationMemberActivityDaily,
  organizationSearchMcpInvocation,
  project,
  user,
  workspace,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  backfillDays,
  backfillMemberActivityDay,
} from '@/lib/organizations/member-activity/backfill'

/** A day no other suite writes, since a backfilled day is replaced for every organization. */
const DAY = '2025-03-17'
const NEXT_DAY = '2025-03-18'
const organizationId = generateId()
const userId = generateId()
const projectId = generateId()
const workspaceId = generateId()

async function chat(values: Partial<typeof copilotChats.$inferInsert> = {}) {
  const id = generateId()
  await db
    .insert(copilotChats)
    .values({ id, userId, organizationId, type: 'mothership', ...values })
  return id
}

async function question(
  chatId: string,
  content: Record<string, unknown>,
  at = `${DAY}T10:00:00Z`,
  messageId = generateId(),
  streamId: string | null = null
) {
  await db
    .insert(copilotMessages)
    .values({ chatId, messageId, role: 'user', content, streamId, createdAt: new Date(at) })
}

async function counts() {
  const rows = await db
    .select()
    .from(organizationMemberActivityDaily)
    .where(eq(organizationMemberActivityDaily.organizationId, organizationId))
  return Object.fromEntries(rows.map((row) => [`${row.surface}@${row.day}`, row.eventCount]))
}

describe('member activity backfill', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Backfill fixture',
      email: `${userId}@backfill.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await db
      .insert(organization)
      .values({ id: organizationId, name: 'Backfill fixture', slug: `backfill-${organizationId}` })
    await db.insert(member).values({ id: generateId(), userId, organizationId, role: 'member' })
    await db
      .insert(project)
      .values({ id: projectId, name: 'Backfill', ownerId: userId, organizationId })
    await db.insert(workspace).values({
      id: workspaceId,
      projectId,
      name: 'Backfill workspace',
      ownerId: userId,
      billedAccountUserId: userId,
      organizationId,
      workspaceMode: 'organization',
    })

    const assistantChat = await chat({ config: { conversationMode: 'agent' } })
    const asked = generateId()
    await question(
      assistantChat,
      { content: 'asked in Assistant mode', requestMode: 'assistant' },
      undefined,
      asked
    )
    const steered = generateId()
    await question(
      assistantChat,
      { content: 'asked in agent mode', requestMode: 'agent' },
      undefined,
      steered
    )
    await question(
      assistantChat,
      { content: 'a steer sent into that turn' },
      `${DAY}T10:00:05Z`,
      generateId(),
      steered
    )
    await question(assistantChat, { content: 'Job: brief', origin: 'job' })
    await question(
      assistantChat,
      { content: 'the next day', requestMode: 'agent' },
      `${NEXT_DAY}T10:00:00Z`
    )
    const fork = await chat()
    await question(
      fork,
      { content: 'asked in Assistant mode', requestMode: 'assistant' },
      undefined,
      asked
    )
    const inboxChat = await chat({ organizationId: null, workspaceId })
    const emailed = generateId()
    await question(inboxChat, { content: 'an emailed request' }, undefined, emailed)
    const forkedInbox = await chat({ organizationId: null, workspaceId })
    await question(forkedInbox, { content: 'an emailed request' }, undefined, emailed)
    await db.insert(mothershipInboxTask).values({
      id: generateId(),
      workspaceId,
      fromEmail: 'sender@example.test',
      subject: 'Request',
      chatId: inboxChat,
      processingStartedAt: new Date(`${DAY}T09:59:00Z`),
      completedAt: new Date(`${DAY}T10:01:00Z`),
    })
    await question(inboxChat, { content: 'typed into the inbox chat later' }, `${DAY}T15:00:00Z`)
    await question(await chat({ externalConversationKey: 'slack:["i","D1","t"]' }), {
      content: 'from Slack',
    })
    await db.insert(organizationSearchMcpInvocation).values(
      (['success', 'rate_limited'] as const).map((outcome) => ({
        id: generateId(),
        organizationId,
        userId,
        authKind: 'personal_api_key' as const,
        toolName: 'search' as const,
        outcome,
        durationMs: 5,
        createdAt: new Date(`${DAY}T12:00:00Z`),
      }))
    )
  })

  afterAll(async () => {
    await db.delete(workspace).where(eq(workspace.id, workspaceId))
    await db.delete(project).where(eq(project.id, projectId))
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(inArray(user.id, [userId]))
  })

  it('counts the day as the live recorder would, and the same again when rerun', async () => {
    const expected = {
      [`assistant@${DAY}`]: 1,
      [`agent@${DAY}`]: 2,
      [`slack@${DAY}`]: 1,
      [`search_mcp@${DAY}`]: 1,
    }
    expect(await backfillMemberActivityDay(DAY, true)).toBe(4)
    expect(await counts()).toEqual({})

    expect(await backfillMemberActivityDay(DAY)).toBe(4)
    expect(await counts()).toEqual(expected)
    await backfillMemberActivityDay(DAY)
    expect(await counts()).toEqual(expected)
  })

  it('covers the days from --since up to, not including, --before', () => {
    expect(backfillDays(new Date(`${DAY}T00:00:00Z`), new Date('2025-03-19T00:00:00Z'))).toEqual([
      DAY,
      NEXT_DAY,
    ])
  })
})
