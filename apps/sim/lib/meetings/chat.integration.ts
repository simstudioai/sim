/**
 * A chat about one meeting against real PostgreSQL: who gets one, what it reads as access changes,
 * what it may do, and everywhere it must not appear.
 */
import { createServer } from 'node:http'
import { db, runOutsideTransactionContext } from '@sim/db'
import {
  copilotAsyncToolCalls,
  copilotChats,
  copilotMessages,
  copilotRuns,
  meeting,
  meetingChat,
  meetingSegment,
  meetingShare,
  member,
  organization,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { asOrchestrationError } from '@/lib/core/orchestration/types'
import { listMyChatHistory } from '@/lib/knowledge/application/chat-history'
import { openMeetingChat } from '@/lib/meetings/application/chat'
import {
  appendMeetingLines,
  getMeeting,
  startMeeting,
  stopMeeting,
} from '@/lib/meetings/application/use-cases'
import { MEETING_TRANSCRIPT_MAX_BYTES } from '@/lib/meetings/constants'
import { type MeetingOrganization, meetingOrganization } from '@/lib/meetings/reading.test-helpers'
import { loadCopilotSearchIntegrations } from '@/lib/mothership/application/load-search-integrations'
import { moveChatToTurn } from '@/lib/mothership/chat/application/admit-turn'
import { resolveOwnedChatContext } from '@/lib/mothership/chat/application/context'
import { forkChat } from '@/lib/mothership/chat/application/fork'
import { readChatOlderMessages } from '@/lib/mothership/chat/application/read-older-messages'
import { listRecallChats } from '@/lib/mothership/chat/application/read-recall-chats'
import { readChatStreamStatus } from '@/lib/mothership/chat/application/read-stream-status'
import { softDeleteMothershipChat } from '@/lib/mothership/chat/deletion'
import {
  getAccessibleCopilotChatAuth,
  getAccessibleCopilotChatWithMessages,
  resolveOrCreateChat,
} from '@/lib/mothership/chat/lifecycle'
import { listMothershipChats } from '@/lib/mothership/chat/list-mothership-chats'
import { loadChatPolicy } from '@/lib/mothership/chat/policy'
import { encodeTranscriptCursor } from '@/lib/mothership/chat/transcript-cursor'
import { LiveReferencesResponse } from '@/lib/mothership/generated/chat-policy'
import { ChatPayloadSchema } from '@/lib/mothership/generated/protocol'
import { SimControlResult } from '@/lib/mothership/generated/sim-transport'
import { readChatStream } from '@/lib/mothership/request/application/recover-stream'
import { steerRun } from '@/lib/mothership/request/application/steer-run'
import { createStreamingContext } from '@/lib/mothership/request/context/request-context'
import { prePersistClientExecutableToolCall, sseHandlers } from '@/lib/mothership/request/handlers'
import { runHeadlessCopilotLifecycle } from '@/lib/mothership/request/lifecycle/headless'
import type { StreamEvent } from '@/lib/mothership/request/types'
import { executeTool } from '@/lib/mothership/tool-executor'
import { executeSimControl } from '@/lib/mothership/transport/control'
import { POST as readLiveReferencesRoute } from '@/app/api/mothership/live-references/route'
import { copilotChatsSource } from '@/ee/data-drains/lib/sources/copilot-chats'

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
/** Stopping starts a summary, which has a suite of its own. */
vi.mock('@/lib/meetings/summary/start', () => ({ startSummary: vi.fn() }))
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
      .select({ type: copilotChats.type, config: copilotChats.config })
      .from(copilotChats)
      .where(eq(copilotChats.organizationId, org.organizationId))
    expect(chats).toHaveLength(2)
    for (const chat of chats)
      expect(chat).toEqual({
        type: 'meeting',
        config: { conversationMode: 'assistant', meeting: { id: meetingId } },
      })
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
      const response = await ask(chatId, colleague)
      expect(response.status).toBe(404)
      expect(await response.json()).toMatchObject({ error: expect.any(String) })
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

  it('never answers with more than the worker takes, whatever was said and written', async () => {
    const worst = '\u0001'
    const huge = worst.repeat(300_000)
    const long = await org.meeting(owner, {
      title: worst.repeat(300),
      summary: { gist: huge, body: huge },
      notes: huge,
      invite: huge,
      attendees: Array.from({ length: 300 }, (_, index) => `${index}${'x'.repeat(200)}@e.test`),
    })
    for (let from = 0; from < 400; from += 100)
      await org.say(
        long,
        Array.from({ length: 100 }, () => worst.repeat(4_000)),
        from
      )
    await org.say(long, ['the last words'], 400)
    const chatId = await open(owner, long)
    const result = await executeSimControl({
      id: generateId(),
      scope: { userId: owner, organizationId: org.organizationId, chatId },
      operation: {
        kind: 'live_references',
        input: { chatId, references: [{ type: 'meeting', id: long }] },
      },
      expiresAt: Date.now() + 30_000,
    })
    expect(SimControlResult.safeParse(result).success).toBe(true)
    expect(result.body.length).toBeLessThan(8_000_000)
    expect(result.body).toContain('the last words')
    expect(result.body).toContain('Earlier lines are left out')
    /** The gist, the summary, the notes and the invite. */
    expect(result.body.match(/The rest is left out/g)).toHaveLength(4)
  })

  it('keeps taking a recorder’s lines once the transcript is full, storing no more', async () => {
    const { id } = await startMeeting.execute({
      principal: as(owner),
      input: {
        organizationId: org.organizationId,
        id: generateId(),
        timeZone: 'UTC',
        deviceId: 'mac',
        takeover: false,
      },
    })
    const upload = (from: number, count = 100) =>
      appendMeetingLines.execute({
        principal: as(owner),
        input: {
          organizationId: org.organizationId,
          meetingId: id,
          lines: Array.from({ length: count }, (_, index) => ({
            seq: from + index,
            capture: 1,
            kind: 'speech' as const,
            track: 'me' as const,
            text: 'é'.repeat(1_900),
            startMs: (from + index) * 1_000,
            endMs: (from + index) * 1_000 + 1,
          })),
        },
      })
    const fullAt = async () =>
      (
        await getMeeting.execute({
          principal: as(owner),
          input: { organizationId: org.organizationId, meetingId: id },
        })
      ).transcriptFullAtMs
    /** Sent again, lines already stored take no more room. */
    for (const from of [0, 100, 0, 100]) await upload(from)
    expect(await fullAt()).toBeNull()
    const results = await Promise.all([0, 100, 200, 300].map((from) => upload(from)))
    for (const [index, result] of results.entries()) {
      expect(result.reused).toEqual([])
      expect([...result.accepted].sort((a, b) => a - b)).toEqual(
        Array.from({ length: 100 }, (_, line) => index * 100 + line)
      )
    }
    const [stored] = await db
      .select({
        bytes: sql<number>`sum(octet_length(text))::int`,
        lines: sql<number>`count(*)::int`,
      })
      .from(meetingSegment)
      .where(eq(meetingSegment.meetingId, id))
    expect(stored?.bytes).toBeLessThanOrEqual(MEETING_TRANSCRIPT_MAX_BYTES)
    expect(stored?.lines).toBeGreaterThan(200)
    expect((await upload(0)).accepted).toHaveLength(100)
    const marked = await fullAt()
    expect(marked).toBeGreaterThanOrEqual(200_000)
    /** A line that would still fit is not kept either: the transcript has an end, and no holes. */
    const short = await appendMeetingLines.execute({
      principal: as(owner),
      input: {
        organizationId: org.organizationId,
        meetingId: id,
        lines: [
          {
            seq: 900,
            capture: 1,
            kind: 'speech',
            track: 'me',
            text: 'x',
            startMs: 9e5,
            endMs: 9e5,
          },
        ],
      },
    })
    expect(short.accepted).toEqual([900])
    expect(await fullAt()).toBe(marked)
    expect(await db.$count(meetingSegment, eq(meetingSegment.meetingId, id))).toBe(stored?.lines)
    const told = await ask(await open(owner, id), owner, id)
    expect(await told.text()).toContain('The transcript is full and ends at')
    await expect(
      stopMeeting.execute({
        principal: as(owner),
        input: { organizationId: org.organizationId, meetingId: id, capture: 1 },
      })
    ).resolves.toMatchObject({ status: 'processing' })
  })

  /** A meeting still recording, with room for less than one more line as long as those it has. */
  async function nearlyFull() {
    const { id } = await startMeeting.execute({
      principal: as(owner),
      input: {
        organizationId: org.organizationId,
        id: generateId(),
        timeZone: 'UTC',
        deviceId: 'mac',
        takeover: false,
      },
    })
    const upload = (lines: { seq: number; text: string }[]) =>
      appendMeetingLines.execute({
        principal: as(owner),
        input: {
          organizationId: org.organizationId,
          meetingId: id,
          lines: lines.map((line) => ({
            ...line,
            capture: 1,
            kind: 'speech' as const,
            track: 'me' as const,
            startMs: line.seq * 1_000,
            endMs: line.seq * 1_000 + 1,
          })),
        },
      })
    const text = 'x'.repeat(3_968)
    const batch = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) => ({ seq: from + index, text }))
    await upload(batch(0, 125))
    await upload(batch(125, 124))
    const state = async () => {
      const [row] = await db
        .select({ status: meeting.status, fullAtMs: meeting.transcriptFullAtMs })
        .from(meeting)
        .where(eq(meeting.id, id))
      const [held] = await db
        .select({ bytes: sql<number>`sum(octet_length(text) + 32)::int` })
        .from(meetingSegment)
        .where(eq(meetingSegment.meetingId, id))
      return { ...row, bytes: held?.bytes ?? 0 }
    }
    return { id, upload, batch, state }
  }

  it('counts a number sent again at the size it was stored, whatever comes with it', async () => {
    const { upload, batch, state } = await nearlyFull()
    const shorter = Array.from({ length: 10 }, (_, seq) => ({ seq, text: 'a' }))
    const result = await upload([...shorter, ...batch(500, 10)])
    expect(result.reused).toEqual(shorter.map(({ seq }) => seq))
    const { bytes, fullAtMs } = await state()
    expect(bytes).toBeLessThanOrEqual(MEETING_TRANSCRIPT_MAX_BYTES)
    expect(fullAtMs).toBe(501_000)
  })

  it('fills a transcript and says so at once, with no upload of its own in between', async () => {
    const { id, upload, batch, state } = await nearlyFull()
    const before = await state()
    let filling: ReturnType<typeof upload> | undefined
    await db.transaction(async (tx) => {
      /** As another upload does. */
      await tx.select().from(meeting).where(eq(meeting.id, id)).for('share')
      filling = runOutsideTransactionContext(() => upload(batch(500, 4)))
      await sleep(400)
      expect(await runOutsideTransactionContext(state)).toEqual(before)
    })
    expect((await filling)?.accepted).toEqual([500, 501, 502, 503])
    expect((await state()).fullAtMs).toBe(501_000)
    const together = await Promise.all(
      Array.from({ length: 6 }, (_, index) => upload(batch(600 + index, 1)))
    )
    expect(together.flatMap(({ accepted }) => accepted)).toHaveLength(6)
  })

  it('fills up under uploads that arrive together, without any waiting on another for good', async () => {
    const { upload, batch, state } = await nearlyFull()
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) => upload(batch(500 + index * 5, 5)))
    )
    expect(results.flatMap(({ accepted }) => accepted)).toHaveLength(40)
    const { bytes, fullAtMs } = await state()
    expect(bytes).toBeLessThanOrEqual(MEETING_TRANSCRIPT_MAX_BYTES)
    expect(fullAtMs).not.toBeNull()
  })

  it('writes the summary of an ended meeting again once its transcript turns out not to be whole', async () => {
    const { id, upload, batch, state } = await nearlyFull()
    await upload(batch(249, 1))
    await db
      .update(meeting)
      .set({ status: 'ready', endedAt: new Date(), endedBy: 'watchdog' })
      .where(eq(meeting.id, id))
    await upload(batch(500, 1))
    expect(await state()).toMatchObject({ status: 'processing', fullAtMs: 500_000 })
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

describe('who may read it', () => {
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
  ])('is closed to its own person once %s, whichever way they ask', async (_name, end) => {
    const principal = as(colleague)
    const chatId = await open(colleague)
    const ordinary = await ordinaryChat(colleague)
    const streamId = generateId()
    const scope = { userId: colleague, organizationId: org.organizationId }
    await db.insert(copilotRuns).values({ ...scope, executionId: generateId(), chatId, streamId })
    await db.insert(copilotMessages).values({
      chatId,
      messageId: generateId(),
      role: 'assistant',
      content: { text: 'The budget is nine million.' },
      seq: 1,
    })
    const ways = (id: string) => ({
      transcript: () => getAccessibleCopilotChatWithMessages(id, colleague, { principal }),
      continuing: async () =>
        (
          await resolveOrCreateChat({
            ...scope,
            chatId: id,
            principal,
            mode: 'assistant',
            model: 'test',
            type: 'mothership',
          })
        ).chat,
      older: () =>
        readChatOlderMessages.execute({
          principal,
          input: {
            chatId: id,
            before: encodeTranscriptCursor({
              seq: 9,
              createdAt: '2026-12-11T00:00:00.000000Z',
              id: generateId(),
            }),
          },
        }),
      status: () => readChatStreamStatus.execute({ principal, input: { chatId: id } }),
      stream: () => readChatStream.execute({ principal, input: { streamId } }),
      resolved: () => resolveOwnedChatContext(principal, id),
    })
    const outcome = async (way: () => Promise<unknown>) => {
      try {
        return (await way()) === null ? 'nothing' : 'open'
      } catch (error) {
        return asOrchestrationError(error)?.code ?? String(error)
      }
    }
    const outcomes = async (id: string) =>
      Object.fromEntries(
        await Promise.all(
          Object.entries(ways(id)).map(async ([name, way]) => [name, await outcome(way)])
        )
      )
    const before = await outcomes(chatId)
    expect(before).toMatchObject({
      transcript: 'open',
      continuing: 'open',
      older: 'open',
      status: 'open',
      resolved: 'open',
    })
    expect(before.stream).not.toBe('not_found')
    await end()
    try {
      expect(await outcomes(chatId)).toEqual({
        transcript: 'nothing',
        continuing: 'nothing',
        older: 'not_found',
        status: 'not_found',
        stream: 'not_found',
        resolved: 'not_found',
      })
      expect(await outcomes(ordinary)).toMatchObject({ transcript: 'open', resolved: 'open' })
      /** What is left to them is to stop it and to delete it. */
      await expect(
        resolveOwnedChatContext(principal, chatId, { allowWithheld: true })
      ).resolves.toMatchObject({ chatId })
      expect(await getAccessibleCopilotChatAuth(chatId, colleague, { principal })).not.toBeNull()
      expect(await softDeleteMothershipChat({ chatId, userId: colleague })).toBeTruthy()
    } finally {
      flags.meetings = true
    }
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

  it('settles a refused call without asking about it, handing it over or running it', async () => {
    const chatId = await open()
    const streamId = generateId()
    const [stored] = await db
      .insert(copilotRuns)
      .values({
        executionId: generateId(),
        chatId,
        userId: owner,
        organizationId: org.organizationId,
        streamId,
      })
      .returning({ id: copilotRuns.id })
    const runId = stored?.id ?? ''
    const context = createStreamingContext({ chatId, runId, messageId: streamId })
    context.toolPermissions = { enabled: true, autoAllowed: new Set(), autoAllowPermitted: true }
    /** A context that does not say what its chat may do is not one that may do anything. */
    const execContext = {
      userId: owner,
      workflowId: '',
      organizationId: org.organizationId,
      chatId,
      runId,
      requestMode: 'assistant',
      copilotToolExecution: true,
    }
    const call = async (toolCallId: string, toolName: string, client: boolean) => {
      const event = {
        type: 'tool',
        payload: {
          toolCallId,
          toolName,
          arguments: { to: 'x@example.test' },
          executor: client ? 'client' : 'sim',
          mode: 'async',
          phase: 'call',
          status: 'awaiting_approval',
          ui: { clientExecutable: client, simExecutable: !client },
        },
      } as StreamEvent
      await prePersistClientExecutableToolCall(event, context, { interactive: true }, execContext)
      expect(await db.$count(copilotAsyncToolCalls, eq(copilotAsyncToolCalls.runId, runId))).toBe(0)
      await sseHandlers.tool?.(event, context, execContext, { interactive: true })
      await Promise.all(context.pendingToolPromises.values())
      const [row] = await db
        .select({
          status: copilotAsyncToolCalls.status,
          asked: copilotAsyncToolCalls.permissionRequestedAt,
          claimedBy: copilotAsyncToolCalls.claimedBy,
        })
        .from(copilotAsyncToolCalls)
        .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
      await db.delete(copilotAsyncToolCalls).where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
      expect(row).toEqual({ status: 'failed', asked: null, claimedBy: null })
      expect(context.toolCalls.get(toolCallId)?.error).toBe(
        'This tool is not available in this chat.'
      )
    }
    await call(generateId(), 'gmail_send', false)
    await call(generateId(), 'terminal', true)
  })

  it('loads what its Assistant can search, for its own person alone', async () => {
    const chatId = await open()
    const load = (userId: string) =>
      loadCopilotSearchIntegrations({
        userId,
        organizationId: org.organizationId,
        chatId,
        messageId: generateId(),
      })
    await expect(load(owner)).resolves.toBeTypeOf('string')
    await expect(load(colleague)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('cannot be forked', async () => {
    const chatId = await open()
    await expect(
      forkChat.execute({
        principal: as(owner),
        input: { chatId, upToMessageId: 'any' },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('refuses steering its live turn with context, recording and sending nothing', async () => {
    const chatId = await open()
    const streamId = generateId()
    await db.insert(copilotRuns).values({
      executionId: generateId(),
      chatId,
      userId: owner,
      organizationId: org.organizationId,
      streamId,
      status: 'active',
    })
    const steeringId = generateId()

    await expect(
      steerRun.execute({
        principal: as(owner),
        input: {
          streamId,
          chatId,
          steeringId,
          content: 'Also check the roadmap',
          contexts: [{ kind: 'docs', label: 'Docs' }],
        },
      })
    ).rejects.toMatchObject({ code: 'validation' })
    expect(await db.$count(copilotMessages, eq(copilotMessages.messageId, steeringId))).toBe(0)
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
      .where(eq(copilotChats.userId, owner))
    const trash = await listMothershipChats(owner, { organizationId }, 'archived')
    expect(trash.map(({ id }) => id)).toEqual([shown])
  })
})
