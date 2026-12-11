/**
 * A chat about one meeting against real PostgreSQL: who gets one, what it reads as access changes,
 * what it may do, and everywhere it must not appear.
 */
import { createServer } from 'node:http'
import { db } from '@sim/db'
import {
  copilotChats,
  copilotMessages,
  meeting,
  meetingChat,
  meetingShare,
  member,
  organization,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { and, eq, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copilotChatsSource } from '@/lib/data-drains/sources/copilot-chats'
import { listMyChatHistory } from '@/lib/knowledge/application/chat-history'
import { openMeetingChat } from '@/lib/meetings/application/chat'
import { type MeetingOrganization, meetingOrganization } from '@/lib/meetings/reading.test-helpers'
import { moveChatToTurn } from '@/lib/mothership/chat/application/admit-turn'
import { forkChat } from '@/lib/mothership/chat/application/fork'
import { listRecallChats } from '@/lib/mothership/chat/application/read-recall-chats'
import { listMothershipChats } from '@/lib/mothership/chat/list-mothership-chats'
import { loadChatPolicy } from '@/lib/mothership/chat/policy'
import { LiveReferencesResponse } from '@/lib/mothership/generated/chat-policy'
import { ChatPayloadSchema } from '@/lib/mothership/generated/protocol'
import { runHeadlessCopilotLifecycle } from '@/lib/mothership/request/lifecycle/headless'
import { executeTool } from '@/lib/mothership/tool-executor'
import { executeSimControl } from '@/lib/mothership/transport/control'
import { GET as listTrayChats } from '@/app/api/copilot/chats/route'
import { POST as readLiveReferencesRoute } from '@/app/api/mothership/live-references/route'

const { flags, worker, session } = vi.hoisted(() => ({
  flags: { meetings: true },
  worker: { origin: '' },
  session: { userId: '' },
}))
vi.mock('@/lib/core/config/feature-flags', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/config/feature-flags')>()
  return {
    ...actual,
    isFeatureEnabled: (...args: Parameters<typeof actual.isFeatureEnabled>) =>
      args[0] === 'meetings' ? Promise.resolve(flags.meetings) : actual.isFeatureEnabled(...args),
  }
})
vi.mock('@/lib/mothership/server/agent-url', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mothership/server/agent-url')>()),
  getMothershipBaseURL: async () => worker.origin,
}))
vi.mock('@/lib/mothership/request/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mothership/request/http')>()),
  authenticateCopilotRequestSessionOnly: async () => ({
    userId: session.userId,
    isAuthenticated: true,
  }),
}))

let org: MeetingOrganization
let owner: string
let colleague: string
let meetingId: string

const as = (userId: string) => createSessionPrincipal({ userId })
const open = async (userId = owner, id = meetingId) =>
  (
    await openMeetingChat.execute({
      principal: as(userId),
      input: { organizationId: org.organizationId, meetingId: id },
    })
  ).chatId

/** What the worker is told when it asks, over HTTP as it asks. */
async function ask(
  chatId: string,
  userId = owner,
  id = meetingId,
  key = process.env.INTERNAL_API_SECRET ?? '',
  asked = chatId
) {
  return readLiveReferencesRoute(
    new NextRequest('http://localhost:3000/api/mothership/live-references', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'x-mothership-user-id': userId,
        'x-mothership-chat-id': chatId,
        'x-mothership-organization-id': org.organizationId,
      },
      body: JSON.stringify({ chatId: asked, references: [{ type: 'meeting', id }] }),
    }),
    { params: Promise.resolve({}) }
  )
}
async function parts(chatId: string, userId = owner): Promise<string[] | null> {
  const response = await ask(chatId, userId)
  expect(response.status).toBe(200)
  return LiveReferencesResponse.parse(await response.json()).references[0]?.content ?? null
}
const content = async (chatId: string, userId = owner) =>
  (await parts(chatId, userId))?.join('\n') ?? null

const ordinaryChat = async (userId = owner) => {
  const [chat] = await db
    .insert(copilotChats)
    .values({
      userId,
      organizationId: org.organizationId,
      type: 'mothership',
      config: { conversationMode: 'assistant' },
      createdAt: new Date('2026-01-01T00:00:00Z'),
    })
    .returning({ id: copilotChats.id })
  return chat?.id ?? ''
}

beforeEach(async () => {
  org = await meetingOrganization()
  owner = await org.person()
  colleague = await org.person()
  meetingId = await org.meeting(owner, {
    title: 'Halyard weekly',
    lines: ['the budget is nine million', 'ship it on friday'],
    summary: { gist: 'Halyard ships Friday.', body: '### Launch' },
    notes: 'ask about severance',
    invite: 'confidential dial-in 4471',
    attendees: ['guest@example.test'],
    sharedWith: [colleague],
  })
})
afterEach(() => org.cleanUp())

describe('opening it', () => {
  it('gives everyone who may open the meeting one chat of their own, however often they ask at once', async () => {
    const mine = await Promise.all(Array.from({ length: 5 }, () => open()))
    const theirs = await open(colleague)
    expect(new Set(mine).size).toBe(1)
    expect(theirs).not.toBe(mine[0])
    const chats = await db
      .select({ userId: copilotChats.userId, config: copilotChats.config })
      .from(copilotChats)
      .where(eq(copilotChats.organizationId, org.organizationId))
    expect(chats).toHaveLength(2)
    for (const chat of chats)
      expect(chat.config).toEqual({ conversationMode: 'assistant', meeting: { id: meetingId } })
  })

  it('is refused to a member the meeting is not shared with, who leaves nothing behind', async () => {
    const outsider = await org.person()
    await expect(open(outsider)).rejects.toMatchObject({ code: 'not_found' })
    await db.delete(meetingShare).where(eq(meetingShare.userId, colleague))
    await expect(open(colleague)).rejects.toMatchObject({ code: 'not_found' })
    expect(
      await db
        .select({ id: copilotChats.id })
        .from(copilotChats)
        .where(eq(copilotChats.organizationId, org.organizationId))
    ).toEqual([])
  })

  it('makes a new one once the old one was deleted', async () => {
    const first = await open()
    await db.update(copilotChats).set({ deletedAt: new Date() }).where(eq(copilotChats.id, first))
    const second = await open()
    expect(second).not.toBe(first)
    expect(await open()).toBe(second)
  })
})

describe('what it reads', () => {
  it('gives the owner everything, and a recipient neither the notes nor the invite', async () => {
    const mine = await content(await open())
    for (const text of [
      'nine million',
      'Halyard ships Friday',
      'severance',
      'dial-in 4471',
      'guest@',
    ])
      expect(mine).toContain(text)
    const theirs = await content(await open(colleague), colleague)
    for (const text of ['nine million', 'Halyard ships Friday', 'guest@'])
      expect(theirs).toContain(text)
    expect(theirs).not.toContain('severance')
    expect(theirs).not.toContain('dial-in 4471')
    expect(theirs).not.toContain('private notes')
  })

  it.each([
    [
      'the share is revoked',
      () => db.delete(meetingShare).where(eq(meetingShare.meetingId, meetingId)),
    ],
    [
      'the meeting is deleted',
      () => db.update(meeting).set({ deletedAt: new Date() }).where(eq(meeting.id, meetingId)),
    ],
    [
      'meetings are turned off',
      async () => {
        flags.meetings = false
      },
    ],
  ])('stops at once when %s', async (_name, end) => {
    const chatId = await open(colleague)
    expect(await content(chatId, colleague)).toContain('nine million')
    await end()
    try {
      expect(await parts(chatId, colleague)).toBeNull()
    } finally {
      flags.meetings = true
    }
  })

  it.each([
    [
      'transcript sharing is turned off',
      { meetingSettings: { transcriptSharing: false } },
      'turned off sharing transcripts',
    ],
    [
      'the transcript expires',
      { dataRetentionSettings: { meetingTranscriptRetentionHours: 24 } },
      'retention policy',
    ],
  ])('keeps the summary but loses the transcript when %s', async (_name, settings, notice) => {
    await db
      .update(meeting)
      .set({ startedAt: new Date(Date.now() - 25 * 3_600_000) })
      .where(eq(meeting.id, meetingId))
    const chatId = await open(colleague)
    expect(await content(chatId, colleague)).toContain('nine million')
    await db.update(organization).set(settings).where(eq(organization.id, org.organizationId))
    const after = await content(chatId, colleague)
    expect(after).not.toContain('nine million')
    expect(after).toContain('Halyard ships Friday')
    expect(after).toContain(notice)
  })

  it('keeps everything but its last part the same while the meeting goes on', async () => {
    const long = await org.meeting(owner)
    await org.say(
      long,
      Array.from({ length: 250 }, (_, index) => `line ${index}`)
    )
    meetingId = long
    const chatId = await open()
    const before = (await parts(chatId)) ?? []
    await org.say(long, ['one more thing'], 250)
    const after = (await parts(chatId)) ?? []
    expect(before.length).toBeGreaterThan(2)
    expect(after.slice(0, -1)).toEqual(before.slice(0, -1))
    expect(after.at(-1)).toContain('one more thing')
    expect(after.join('\n').match(/line \d+/g)).toHaveLength(250)
  })

  it('answers a self-hosted worker the same way', async () => {
    const chatId = await open()
    const result = await executeSimControl({
      id: generateId(),
      scope: { userId: owner, organizationId: org.organizationId, chatId },
      operation: {
        kind: 'live_references',
        input: { chatId, references: [{ type: 'meeting', id: meetingId }] },
      },
      expiresAt: Date.now() + 10_000,
    })
    expect(result.status).toBe(200)
    expect(result.body).toContain('nine million')
  })

  it.each([
    ['the wrong key', async () => ask(await open(), owner, meetingId, 'wrong'), 401],
    ["someone else's chat", async () => ask(await open(), colleague), 404],
    [
      'one chat asking for another',
      async () => {
        const other = await open(owner, await org.meeting(owner))
        return ask(other, owner, meetingId, undefined, await open())
      },
      404,
    ],
    ['an ordinary chat', async () => ask(await ordinaryChat()), 404],
    [
      'a meeting the chat is not about',
      async () => ask(await open(), owner, await org.meeting(owner, { lines: ['x'] })),
      403,
    ],
    [
      'a chat that was deleted',
      async () => {
        const chatId = await open()
        await db
          .update(copilotChats)
          .set({ deletedAt: new Date() })
          .where(eq(copilotChats.id, chatId))
        return ask(chatId)
      },
      404,
    ],
    [
      'a person who left the organization',
      async () => {
        const chatId = await open(colleague)
        await db.delete(member).where(eq(member.userId, colleague))
        return ask(chatId, colleague)
      },
      404,
    ],
  ])('refuses %s', async (_name, request, status) => {
    expect((await request()).status).toBe(status)
  })
})

describe('what it may do', () => {
  const run = (toolId: string, chatId: string) =>
    executeTool(
      toolId,
      {},
      {
        userId: owner,
        workflowId: '',
        organizationId: org.organizationId,
        chatId,
        requestMode: 'assistant',
        copilotToolExecution: true,
      }
    )

  it.each([
    'run_function',
    'oauth_get_auth_link',
    'list_my_activity',
    'list_my_chat_history',
    'gmail_send',
    'call_integration_tool',
    'sim_cli',
    'browser_navigate',
  ])('refuses %s, and still does once its link row is gone', async (toolId) => {
    const chatId = await open()
    const refused = { success: false, error: 'This tool is not available in this chat.' }
    expect(await run(toolId, chatId)).toEqual(refused)
    await db.delete(meetingChat).where(eq(meetingChat.chatId, chatId))
    expect(await run(toolId, chatId)).toEqual(refused)
  })

  it.each(['search_workspace', 'read_document', 'search_people', 'search_experts'])(
    'allows %s',
    async (toolId) => {
      expect((await run(toolId, await open())).error).not.toBe(
        'This tool is not available in this chat.'
      )
    }
  )

  it('never leaves Assistant mode', async () => {
    const chatId = await open()
    const chat = { userId: owner, organizationId: org.organizationId, chatId }
    const turn = (mode: string) =>
      db.transaction((tx) => moveChatToTurn(tx, chat, { messageId: generateId(), mode }))
    await expect(turn('agent')).rejects.toMatchObject({ code: 'not_found' })
    await expect(turn('plan')).rejects.toMatchObject({ code: 'not_found' })
    await turn('assistant')
    expect(await loadChatPolicy(chatId)).not.toBeNull()
  })

  it('cannot be forked', async () => {
    const chatId = await open()
    await expect(
      forkChat.execute({
        principal: as(owner),
        input: { chatId, upToMessageId: 'any' },
      })
    ).rejects.toMatchObject({ message: 'A chat about a meeting cannot be forked' })
  })

  it('reaches the worker restricted whatever its request carried, and a worker that refuses that runs nothing', async () => {
    const bodies: unknown[] = []
    const server = createServer(async (request, response) => {
      let raw = ''
      for await (const chunk of request) raw += chunk
      if (request.url === '/api/mothership') bodies.push(JSON.parse(raw))
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'Invalid request' }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    worker.origin = `http://127.0.0.1:${typeof address === 'object' ? address?.port : ''}`
    const chatId = await open()
    const send = (mode: string) =>
      runHeadlessCopilotLifecycle(
        {
          message: 'What was decided?',
          userId: owner,
          organizationId: org.organizationId,
          chatId,
          messageId: generateId(),
          mode,
          context: [{ type: 'search_integrations', content: 'accounts' }],
          integrationCatalog: { mcpServerIds: [] },
        },
        {
          userId: owner,
          organizationId: org.organizationId,
          chatId,
          workerRoute: '/api/mothership',
          autoExecuteTools: true,
        }
      )
    try {
      await expect(send('agent')).rejects.toThrow('only answers questions')
      expect(bodies).toEqual([])
      const result = await send('assistant')
      expect(result).toMatchObject({ success: false, toolCalls: [] })
      expect(bodies.length).toBeGreaterThan(0)
      expect(bodies[0]).toMatchObject({
        mode: 'assistant',
        chatPolicy: {
          tools: ['search_workspace', 'read_document', 'search_people', 'search_experts'],
          references: [{ type: 'meeting', id: meetingId }],
        },
      })
      expect(bodies[0]).not.toHaveProperty('context')
      expect(bodies[0]).not.toHaveProperty('integrationCatalog')
      expect(ChatPayloadSchema.safeParse(bodies[0]).error).toBeUndefined()
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })
})

describe('where it appears', () => {
  it('is in no list of chats, no history and no export, beside an ordinary chat that is', async () => {
    const hidden = await open()
    const shown = await ordinaryChat()
    await db
      .update(copilotChats)
      .set({ createdAt: new Date('2026-01-01T00:00:00Z') })
      .where(eq(copilotChats.id, hidden))
    for (const chatId of [hidden, shown])
      await db.insert(copilotMessages).values({
        chatId,
        messageId: generateId(),
        role: 'user',
        seq: 1,
        content: { id: generateId(), role: 'user', content: 'question', requestMode: 'assistant' },
      })
    const { organizationId } = org
    session.userId = owner
    const seen = {
      sidebar: (await listMothershipChats(owner, { organizationId })).map(({ id }) => id),
      recall: (
        await listRecallChats({
          userId: owner,
          owner: { organizationId },
          excludeChatId: generateId(),
          includePlanChats: true,
          limit: 50,
        })
      ).map(({ id }) => id),
      tray: (
        (await (await listTrayChats(new NextRequest('http://localhost/api/copilot/chats'))).json())
          .chats as { id: string }[]
      ).map(({ id }) => id),
      history: (
        await listMyChatHistory.execute({ principal: as(owner), input: { organizationId } })
      ).questions.map(({ chatId }) => chatId),
      drain: [] as string[],
    }
    for await (const rows of copilotChatsSource.pages({
      organizationId,
      cursor: null,
      chunkSize: 100,
      signal: new AbortController().signal,
    }))
      seen.drain.push(...rows.map(({ id }) => id))
    for (const [place, ids] of Object.entries(seen)) {
      expect(ids, place).toContain(shown)
      expect(ids, place).not.toContain(hidden)
    }
    await db
      .update(copilotChats)
      .set({ deletedAt: new Date() })
      .where(and(eq(copilotChats.userId, owner), sql`true`))
    const trash = await listMothershipChats(owner, { organizationId }, 'archived')
    expect(trash.map(({ id }) => id)).toEqual([shown])
  })
})
