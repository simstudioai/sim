/**
 * `list_my_chat_history` against real PostgreSQL: whose questions it returns, which conversations
 * and turns it leaves out, its window bounds, keyset paging across identical timestamps, answer
 * excerpts, and the principals it refuses.
 */
import type { SessionPrincipal, WorkspaceApiKeyPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  copilotChats,
  copilotMessages,
  member,
  organization,
  permissions,
  project,
  user,
  workspace,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/** What the caller may open now: chat reads decide it from Build and Plan mode, stood in here. */
const access = vi.hoisted(() => ({ canBuild: true, planEnabled: false }))
vi.mock('@/lib/mothership/chat/organization-chats', async (importOriginal) => {
  const { OrchestrationError } = await import('@/lib/core/orchestration/types')
  return {
    ...(await importOriginal<typeof import('@/lib/mothership/chat/organization-chats')>()),
    requireOrganizationBuildPermission: async () => {
      if (!access.canBuild) throw new OrchestrationError('forbidden', 'Build requires permission')
    },
  }
})
vi.mock('@/lib/mothership/feature-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mothership/feature-flags')>()),
  isPlanModeEnabled: async () => access.planEnabled,
}))

import { OrganizationMembershipNotFoundError } from '@/lib/core/application/organization-authorization'
import { PrincipalKindAuthorizationError } from '@/lib/core/application/workspace-authorization'
import { listMyChatHistory } from '@/lib/knowledge/application/chat-history'

const organizationId = generateId()
const otherOrganizationId = generateId()
const callerId = generateId()
const colleagueId = generateId()
const outsiderId = generateId()
const users = [callerId, colleagueId, outsiderId]
const organizationProjectId = generateId()
const otherProjectId = generateId()
const openWorkspaceId = generateId()
const closedWorkspaceId = generateId()
const otherOrganizationWorkspaceId = generateId()

const WINDOW = { startDate: '2026-11-01T00:00:00Z', endDate: '2026-11-08T00:00:00Z' }

function session(userId: string): SessionPrincipal {
  return { kind: 'session', userId, sessionId: generateId() }
}

function list(input: Record<string, unknown> = {}, userId = callerId) {
  return listMyChatHistory.execute({
    principal: session(userId),
    input: { ...WINDOW, organizationId, ...input },
  })
}

async function chat(values: Partial<typeof copilotChats.$inferInsert> = {}): Promise<string> {
  const id = generateId()
  await db.insert(copilotChats).values({
    id,
    userId: callerId,
    organizationId,
    type: 'mothership',
    ...values,
  })
  return id
}

async function ask(
  chatId: string,
  content: string,
  createdAt: string,
  extra: Partial<typeof copilotMessages.$inferInsert> = {}
): Promise<void> {
  await db.insert(copilotMessages).values({
    chatId,
    messageId: generateId(),
    role: 'user',
    content: { content },
    createdAt: new Date(createdAt),
    ...extra,
  })
}

describe('list_my_chat_history', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      users.map((id) => ({
        id,
        name: 'History fixture',
        email: `${id}@chat-history.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(organization).values(
      [organizationId, otherOrganizationId].map((id) => ({
        id,
        name: 'History fixture',
        slug: `history-${id}`,
      }))
    )
    await db.insert(member).values([
      { id: generateId(), userId: callerId, organizationId, role: 'member' },
      { id: generateId(), userId: colleagueId, organizationId, role: 'member' },
      {
        id: generateId(),
        userId: outsiderId,
        organizationId: otherOrganizationId,
        role: 'member',
      },
    ])
    await db.insert(project).values([
      { id: organizationProjectId, name: 'History', ownerId: colleagueId, organizationId },
      {
        id: otherProjectId,
        name: 'History',
        ownerId: outsiderId,
        organizationId: otherOrganizationId,
      },
    ])
    await db.insert(workspace).values(
      [
        [openWorkspaceId, organizationProjectId, organizationId],
        [closedWorkspaceId, organizationProjectId, organizationId],
        [otherOrganizationWorkspaceId, otherProjectId, otherOrganizationId],
      ].map(([id, projectId, orgId]) => ({
        id,
        projectId,
        name: 'History workspace',
        ownerId: orgId === organizationId ? colleagueId : outsiderId,
        billedAccountUserId: orgId === organizationId ? colleagueId : outsiderId,
        organizationId: orgId,
        workspaceMode: 'organization' as const,
      }))
    )
    await db.insert(permissions).values(
      [openWorkspaceId, otherOrganizationWorkspaceId].map((entityId) => ({
        id: generateId(),
        userId: callerId,
        entityType: 'workspace',
        entityId,
        permissionType: 'write' as const,
      }))
    )
  })

  beforeEach(async () => {
    await db.delete(copilotChats).where(inArray(copilotChats.userId, users))
  })

  afterAll(async () => {
    await db.delete(copilotChats).where(inArray(copilotChats.userId, users))
    await db
      .delete(workspace)
      .where(
        inArray(workspace.id, [openWorkspaceId, closedWorkspaceId, otherOrganizationWorkspaceId])
      )
    await db.delete(project).where(inArray(project.id, [organizationProjectId, otherProjectId]))
    await db
      .delete(organization)
      .where(inArray(organization.id, [organizationId, otherOrganizationId]))
    await db.delete(user).where(inArray(user.id, users))
  })

  it("returns only the caller's own questions, oldest first, with their surface and link", async () => {
    const assistant = await chat()
    const slack = await chat({ externalConversationKey: 'slack:["i","D1","t"]' })
    const agent = await chat({ config: { conversationMode: 'agent' } })
    await ask(assistant, 'second', '2026-11-02T10:00:00Z')
    await ask(slack, 'first', '2026-11-01T09:00:00Z')
    await ask(agent, 'third', '2026-11-03T08:00:00Z')
    await ask(await chat({ userId: colleagueId }), 'colleague question', '2026-11-02T11:00:00Z')

    const { questions, nextCursor } = await list()

    expect(
      questions.map(({ question, surface, timestamp }) => [question, surface, timestamp])
    ).toEqual([
      ['first', 'slack', '2026-11-01T09:00:00.000Z'],
      ['second', 'assistant', '2026-11-02T10:00:00.000Z'],
      ['third', 'agent', '2026-11-03T08:00:00.000Z'],
    ])
    expect(questions[1]?.conversationUrl).toMatch(
      new RegExp(`/o/${organizationId}/search/chat/${assistant}$`)
    )
    expect(nextCursor).toBeUndefined()
  })

  it('leaves out deleted conversations and messages, automated turns, workflow copilot and benchmark chats', async () => {
    const kept = await chat()
    await ask(kept, 'kept', '2026-11-02T10:00:00Z')
    await ask(kept, 'deleted message', '2026-11-02T10:01:00Z', { deletedAt: new Date() })
    await ask(kept, 'scheduled job brief', '2026-11-02T10:02:00Z', {
      content: { content: 'Job: brief', origin: 'job' },
    })
    await ask(await chat({ deletedAt: new Date() }), 'deleted chat', '2026-11-02T11:00:00Z')
    await ask(
      await chat({ config: { benchmark: { id: 'b' } } }),
      'benchmark',
      '2026-11-02T12:00:00Z'
    )
    await ask(
      await chat({ type: 'copilot', organizationId: null, workspaceId: openWorkspaceId }),
      'workflow copilot',
      '2026-11-02T13:00:00Z'
    )

    expect((await list()).questions.map((q) => q.question)).toEqual(['kept'])
  })

  it("includes home chats only in the organization's workspaces the caller can open", async () => {
    await ask(
      await chat({ organizationId: null, workspaceId: openWorkspaceId }),
      'open workspace',
      '2026-11-02T10:00:00Z'
    )
    await ask(
      await chat({ organizationId: null, workspaceId: closedWorkspaceId }),
      'closed workspace',
      '2026-11-02T11:00:00Z'
    )
    await ask(
      await chat({ organizationId: null, workspaceId: otherOrganizationWorkspaceId }),
      'other organization',
      '2026-11-02T12:00:00Z'
    )

    const { questions } = await list()
    expect(questions.map((q) => [q.question, q.surface])).toEqual([['open workspace', 'agent']])
    expect(questions[0]?.conversationUrl).toMatch(new RegExp(`/workspace/${openWorkspaceId}/chat/`))
  })

  it('leaves out conversations the caller can no longer open', async () => {
    await ask(await chat(), 'assistant', '2026-11-02T10:00:00Z')
    await ask(
      await chat({ config: { conversationMode: 'agent' } }),
      'org agent',
      '2026-11-02T10:01:00Z'
    )
    await ask(
      await chat({ config: { conversationMode: 'plan' } }),
      'org plan',
      '2026-11-02T10:02:00Z'
    )
    await ask(
      await chat({ organizationId: null, workspaceId: openWorkspaceId }),
      'workspace agent',
      '2026-11-02T10:03:00Z'
    )
    const questions = async () => (await list()).questions.map((q) => q.question)

    try {
      expect(await questions()).toEqual(['assistant', 'org agent', 'workspace agent'])
      access.planEnabled = true
      expect(await questions()).toEqual(['assistant', 'org agent', 'org plan', 'workspace agent'])
      access.canBuild = false
      expect(await questions()).toEqual(['assistant', 'workspace agent'])
    } finally {
      access.canBuild = true
      access.planEnabled = false
    }
  })

  it('includes startDate and excludes endDate, and refuses a window over 92 days', async () => {
    const id = await chat()
    await ask(id, 'at start', WINDOW.startDate)
    await ask(id, 'at end', WINDOW.endDate)

    expect((await list()).questions.map((q) => q.question)).toEqual(['at start'])
    await expect(
      list({ startDate: '2026-01-01T00:00:00Z', endDate: '2026-04-04T00:00:00Z' })
    ).rejects.toThrow(/at most 92 days/)
    await expect(list({ endDate: WINDOW.startDate })).rejects.toThrow(/after startDate/)
  })

  it('pages through questions asked at the same instant without repeating or skipping one', async () => {
    const id = await chat()
    for (let index = 0; index < 5; index++) await ask(id, `q${index}`, '2026-11-02T10:00:00Z')

    const seen: string[] = []
    let cursor: string | undefined
    do {
      const page = await list({ topK: 2, ...(cursor ? { cursor } : {}) })
      seen.push(...page.questions.map((q) => q.question))
      cursor = page.nextCursor
    } while (cursor)

    expect(seen.sort()).toEqual(['q0', 'q1', 'q2', 'q3', 'q4'])
    await expect(list({ cursor: 'not-a-cursor' })).rejects.toThrow(/nextCursor/)
  })

  it('adds the start of the next answer, without citation tags, only when asked', async () => {
    const id = await chat()
    await ask(id, 'what shipped?', '2026-11-02T10:00:00Z')
    await db.insert(copilotMessages).values({
      chatId: id,
      messageId: generateId(),
      role: 'assistant',
      content: {
        content: `Two releases shipped <source>{"id":"c1"}</source>.  ${'x'.repeat(900)}`,
      },
      createdAt: new Date('2026-11-02T10:00:30Z'),
    })

    const withAnswers = (await list({ includeAnswers: true })).questions[0]
    expect(withAnswers?.answerExcerpt?.startsWith('Two releases shipped . x')).toBe(true)
    expect(withAnswers?.answerExcerpt?.length).toBeLessThan(700)
    expect((await list()).questions[0]?.answerExcerpt).toBeUndefined()
  })

  it("gives an unanswered question no answer, rather than the next question's", async () => {
    const id = await chat()
    await ask(id, 'stopped question', '2026-11-02T10:00:00Z')
    await ask(id, 'deleted question', '2026-11-02T10:00:20Z', { deletedAt: new Date() })
    await db.insert(copilotMessages).values({
      chatId: id,
      messageId: generateId(),
      role: 'assistant',
      content: { content: 'The answer to the deleted question' },
      createdAt: new Date('2026-11-02T10:00:30Z'),
    })
    await ask(id, 'answered question', '2026-11-02T10:01:00Z')
    await db.insert(copilotMessages).values({
      chatId: id,
      messageId: generateId(),
      role: 'assistant',
      content: { content: 'The answer to the second question' },
      createdAt: new Date('2026-11-02T10:01:30Z'),
    })

    const { questions } = await list({ includeAnswers: true })
    expect(questions.map((q) => [q.question, q.answerExcerpt])).toEqual([
      ['stopped question', undefined],
      ['answered question', 'The answer to the second question'],
    ])
  })

  it("finds a reply that shares its question's timestamp, in transcript order", async () => {
    const id = await chat()
    const at = new Date('2026-11-02T10:00:00Z')
    await db.insert(copilotMessages).values([
      {
        id: 'ffffffff-ffff-4fff-bfff-ffffffffffff',
        chatId: id,
        messageId: generateId(),
        role: 'user',
        content: { content: 'same instant' },
        seq: 1,
        createdAt: at,
      },
      {
        id: '00000000-0000-4000-8000-000000000000',
        chatId: id,
        messageId: generateId(),
        role: 'assistant',
        content: { content: 'Saved reply' },
        seq: 2,
        createdAt: at,
      },
    ])

    const { questions } = await list({ includeAnswers: true })
    expect(questions.map((q) => [q.question, q.answerExcerpt])).toEqual([
      ['same instant', 'Saved reply'],
    ])
  })

  it('reads bounds in their own offset and runs to now without an endDate', async () => {
    const id = await chat()
    await ask(id, 'late on the 1st in Los Angeles', '2026-11-02T07:30:00Z')
    await ask(id, 'recent', new Date(Date.now() - 60_000).toISOString())

    const losAngeles = await list({
      startDate: '2026-11-01T00:00:00-08:00',
      endDate: '2026-11-02T00:00:00-08:00',
    })
    expect(losAngeles.questions.map((q) => q.question)).toEqual(['late on the 1st in Los Angeles'])
    const sinceYesterday = await list({
      startDate: new Date(Date.now() - 86_400_000).toISOString(),
      endDate: undefined,
    })
    expect(sinceYesterday.questions.map((q) => q.question)).toEqual(['recent'])
    const futureEnd = await list({
      startDate: new Date(Date.now() - 91 * 86_400_000).toISOString(),
      endDate: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    })
    expect(futureEnd.questions.map((q) => q.question)).toContain('recent')
  })

  it('refuses a caller outside the organization and a principal that is not a person', async () => {
    await ask(await chat(), 'private', '2026-11-02T10:00:00Z')

    await expect(list({}, outsiderId)).rejects.toBeInstanceOf(OrganizationMembershipNotFoundError)
    const workspaceKey: WorkspaceApiKeyPrincipal = {
      kind: 'workspace_api_key',
      workspaceId: openWorkspaceId,
      keyId: generateId(),
      access: 'read',
    }
    await expect(
      listMyChatHistory.execute({
        principal: workspaceKey,
        input: { ...WINDOW, organizationId },
      })
    ).rejects.toBeInstanceOf(PrincipalKindAuthorizationError)
  })
})
