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
  mothershipInboxTask,
  organization,
  permissions,
  project,
  user,
  workspace,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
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

import { UNREADABLE_CURSOR_MESSAGE } from '@/lib/api/cursor-binding'
import { INVALID_CURSOR_MESSAGE } from '@/lib/api/list-query'
import { OrganizationMembershipNotFoundError } from '@/lib/core/application/organization-authorization'
import { PrincipalKindAuthorizationError } from '@/lib/core/application/workspace-authorization'
import {
  listMyChatHistory,
  SEARCH_MCP_CHAT_SURFACE,
} from '@/ee/sim-search/application/chat-history'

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

/** Oldest first unless a test asks otherwise, so fixtures read in the order they were written. */
function list(input: Record<string, unknown> = {}, userId = callerId) {
  return listMyChatHistory.execute({
    principal: session(userId),
    input: { ...WINDOW, sortBy: 'oldest', organizationId, ...input },
  })
}

/** Each chat's transcript position, as `persistCopilotChatTurn` numbers saved messages. */
const seqs = new Map<string, number>()
function nextSeq(chatId: string): number {
  const seq = (seqs.get(chatId) ?? 0) + 1
  seqs.set(chatId, seq)
  return seq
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
    seq: nextSeq(chatId),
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
    const searchMcp = await chat({ config: { surface: SEARCH_MCP_CHAT_SURFACE } })
    await ask(searchMcp, 'fourth', '2026-11-04T08:00:00Z')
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
      ['fourth', 'search_mcp', '2026-11-04T08:00:00.000Z'],
    ])
    expect(questions[1]?.conversationUrl).toMatch(
      new RegExp(`/o/${organizationId}/search/chat/${assistant}$`)
    )
    expect(questions[3]?.conversationUrl).toMatch(
      new RegExp(`/o/${organizationId}/search/chat/${searchMcp}$`)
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

  it('opens every workspace of the organization to an admin, without a permission on each', async () => {
    await ask(
      await chat({ organizationId: null, workspaceId: closedWorkspaceId }),
      'closed workspace',
      '2026-11-02T11:00:00Z'
    )
    expect((await list()).questions).toEqual([])
    await db
      .update(member)
      .set({ role: 'admin' })
      .where(and(eq(member.userId, callerId), eq(member.organizationId, organizationId)))
    try {
      expect((await list()).questions.map((q) => q.question)).toEqual(['closed workspace'])
    } finally {
      await db
        .update(member)
        .set({ role: 'member' })
        .where(and(eq(member.userId, callerId), eq(member.organizationId, organizationId)))
    }
  })

  it('counts zero on the first page of an empty history', async () => {
    expect(await list()).toEqual({
      window: {
        startDate: new Date(WINDOW.startDate).toISOString(),
        endDate: new Date(WINDOW.endDate).toISOString(),
      },
      total: 0,
      questions: [],
    })
  })

  it('caps each question, and counts the whole window on the first page only', async () => {
    const id = await chat()
    await ask(id, 'q'.repeat(2_000), '2026-11-02T10:00:00Z')
    await ask(id, 'short', '2026-11-03T10:00:00Z')

    const first = await list({ topK: 1 })
    expect(first.total).toBe(2)
    expect(first.questions[0]?.question).toBe(`${'q'.repeat(400)}...`)
    const next = await list({ topK: 1, cursor: first.nextCursor })
    expect(next.total).toBeUndefined()
    expect(next.questions.map((q) => q.question)).toEqual(['short'])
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
    await expect(list({ cursor: 'not-a-cursor' })).rejects.toThrow(UNREADABLE_CURSOR_MESSAGE)
  })

  it('adds the start of the next answer, without citation tags, only when asked', async () => {
    const id = await chat()
    await ask(id, 'what shipped?', '2026-11-02T10:00:00Z')
    await db.insert(copilotMessages).values({
      chatId: id,
      messageId: generateId(),
      role: 'assistant',
      seq: nextSeq(id),
      content: {
        content: `Two releases shipped <source>{"id":"c1"}</source>.  ${'x'.repeat(900)}`,
      },
      createdAt: new Date('2026-11-02T10:00:30Z'),
    })

    const withAnswers = (await list({ includeAnswers: true })).questions[0]
    expect(withAnswers?.answerExcerpt?.startsWith('Two releases shipped . x')).toBe(true)
    expect(withAnswers?.answerExcerpt?.length).toBeLessThanOrEqual(303)
    expect((await list()).questions[0]?.answerExcerpt).toBeUndefined()
  })

  it('never shows hidden thinking cut off by the answer prefix', async () => {
    const id = await chat()
    await ask(id, 'a long think', '2026-11-02T10:00:00Z')
    await db.insert(copilotMessages).values({
      chatId: id,
      messageId: generateId(),
      role: 'assistant',
      seq: nextSeq(id),
      content: { content: `<thinking>${'private reasoning '.repeat(400)}</thinking>The answer` },
      createdAt: new Date('2026-11-02T10:00:30Z'),
    })

    const [question] = (await list({ includeAnswers: true })).questions
    expect(question?.answerExcerpt).toBeUndefined()
  })

  it("gives an unanswered question no answer, rather than the next question's", async () => {
    const id = await chat()
    await ask(id, 'stopped question', '2026-11-02T10:00:00Z')
    await ask(id, 'deleted question', '2026-11-02T10:00:20Z', { deletedAt: new Date() })
    await db.insert(copilotMessages).values({
      chatId: id,
      messageId: generateId(),
      role: 'assistant',
      seq: nextSeq(id),
      content: { content: 'The answer to the deleted question' },
      createdAt: new Date('2026-11-02T10:00:30Z'),
    })
    await ask(id, 'answered question', '2026-11-02T10:01:00Z')
    await db.insert(copilotMessages).values({
      chatId: id,
      messageId: generateId(),
      role: 'assistant',
      seq: nextSeq(id),
      content: { content: 'The answer to the second question' },
      createdAt: new Date('2026-11-02T10:01:30Z'),
    })

    const { questions } = await list({ includeAnswers: true })
    expect(questions.map((q) => [q.question, q.answerExcerpt])).toEqual([
      ['stopped question', undefined],
      ['answered question', 'The answer to the second question'],
    ])
  })

  it("pairs a steered turn's reply with its question, and never lists the steer as one", async () => {
    const id = await chat()
    const turn = generateId()
    await ask(id, 'build the report', '2026-11-02T10:00:00Z', { messageId: turn, streamId: turn })
    // Stored as `storeAppliedSteer` stores it: at the reply's seq, just before it.
    const replySeq = nextSeq(id)
    await ask(id, 'use last quarter instead', '2026-11-02T10:00:10Z', {
      streamId: turn,
      seq: replySeq,
    })
    await db.insert(copilotMessages).values({
      chatId: id,
      messageId: generateId(),
      role: 'assistant',
      streamId: turn,
      seq: replySeq,
      content: { content: 'The report for last quarter' },
      createdAt: new Date('2026-11-02T10:00:30Z'),
    })

    const { total, questions } = await list({ includeAnswers: true })
    expect(total).toBe(1)
    expect(questions.map((q) => [q.question, q.answerExcerpt])).toEqual([
      ['build the report', 'The report for last quarter'],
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

  it('lists newest first by default, and a cursor only continues the order it came from', async () => {
    const id = await chat()
    await ask(id, 'earlier', '2026-11-02T10:00:00Z')
    await ask(id, 'later', '2026-11-03T10:00:00Z')

    const newest = await list({ sortBy: undefined, topK: 1 })
    expect(newest.questions.map((q) => q.question)).toEqual(['later'])
    expect(
      (await list({ sortBy: undefined, cursor: newest.nextCursor })).questions.map(
        (q) => q.question
      )
    ).toEqual(['earlier'])
    await expect(list({ sortBy: 'oldest', cursor: newest.nextCursor })).rejects.toThrow(
      INVALID_CURSOR_MESSAGE
    )
  })

  it('continues a page in the window its cursor fixed, whatever dates come with it', async () => {
    const id = await chat()
    await ask(id, 'first', '2026-11-02T10:00:00Z')
    await ask(id, 'second', '2026-11-03T10:00:00Z')

    const page = await list({ topK: 1 })
    const next = await list({
      cursor: page.nextCursor,
      startDate: '2026-11-03T12:00:00Z',
      endDate: '2026-11-04T00:00:00Z',
    })
    expect(next.questions.map((q) => q.question)).toEqual(['second'])
  })

  it('refuses a cursor whose window is longer than a first page may read', async () => {
    const forged = Buffer.from(
      JSON.stringify([
        'oldest',
        '2020-01-01T00:00:00.000Z',
        '2026-11-08T00:00:00.000Z',
        '2026-11-02T10:00:00.000000Z',
        generateId(),
      ])
    ).toString('base64url')
    await expect(list({ cursor: forged })).rejects.toThrow(UNREADABLE_CURSOR_MESSAGE)
  })

  it('finds the answer to a question saved without a transcript seq', async () => {
    const id = await chat()
    await ask(id, 'unnumbered question', '2026-11-02T10:00:00Z', { seq: null })
    await db.insert(copilotMessages).values({
      chatId: id,
      messageId: generateId(),
      role: 'assistant',
      content: { content: 'Unnumbered answer' },
      createdAt: new Date('2026-11-02T10:00:30Z'),
    })

    const { questions } = await list({ includeAnswers: true })
    expect(questions.map((q) => [q.question, q.answerExcerpt])).toEqual([
      ['unnumbered question', 'Unnumbered answer'],
    ])
  })

  it('reads the 7 days before the end without a startDate, and refuses a startDate in the future', async () => {
    const id = await chat()
    await ask(id, 'three days ago', new Date(Date.now() - 3 * 86_400_000).toISOString())
    await ask(id, 'ten days ago', new Date(Date.now() - 10 * 86_400_000).toISOString())

    const lastWeek = await list({ startDate: undefined, endDate: undefined })
    expect(lastWeek.questions.map((q) => q.question)).toEqual(['three days ago'])
    await expect(
      list({ startDate: new Date(Date.now() + 86_400_000).toISOString(), endDate: undefined })
    ).rejects.toThrow(/startDate is in the future/)
  })

  it('never lists an inbox email turn run as the caller, nor a forked copy, but lists what they type after', async () => {
    const inboxChat = await chat({ organizationId: null, workspaceId: openWorkspaceId })
    const emailed = generateId()
    await ask(inboxChat, 'an email from someone else', '2026-11-02T10:00:00Z', {
      messageId: emailed,
    })
    await db.insert(mothershipInboxTask).values({
      id: generateId(),
      workspaceId: openWorkspaceId,
      fromEmail: 'stranger@example.test',
      subject: 'Request',
      chatId: inboxChat,
      processingStartedAt: new Date('2026-11-02T09:59:00Z'),
      completedAt: new Date('2026-11-02T10:01:00Z'),
    })
    await ask(inboxChat, 'my reply in the inbox chat', '2026-11-02T12:00:00Z')
    const longRunChat = await chat({ organizationId: null, workspaceId: openWorkspaceId })
    await ask(longRunChat, 'an email that took a long run', '2026-11-02T15:30:00Z')
    await db.insert(mothershipInboxTask).values({
      id: generateId(),
      workspaceId: openWorkspaceId,
      fromEmail: 'stranger@example.test',
      subject: 'Long run',
      chatId: longRunChat,
      processingStartedAt: new Date('2026-11-02T14:00:00Z'),
    })
    const queuedChat = await chat({ organizationId: null, workspaceId: openWorkspaceId })
    await ask(queuedChat, 'typed while an email waits', '2026-11-02T13:00:00Z')
    await db.insert(mothershipInboxTask).values({
      id: generateId(),
      workspaceId: openWorkspaceId,
      fromEmail: 'stranger@example.test',
      subject: 'Queued',
      chatId: queuedChat,
      createdAt: new Date('2026-11-02T12:30:00Z'),
    })
    const fork = await chat()
    await ask(fork, 'an email from someone else', '2026-11-02T10:00:00Z', { messageId: emailed })
    await ask(fork, 'my own follow-up', '2026-11-02T11:00:00Z')

    expect((await list()).questions.map((q) => q.question)).toEqual([
      'my own follow-up',
      'my reply in the inbox chat',
      'typed while an email waits',
    ])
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
