/**
 * The REST Assistant endpoint against real PostgreSQL and Redis, through its route handler: what it
 * answers whole and as a stream, how each failure reaches the caller, where an unsaved chat stays
 * hidden, and what a call leaves behind. Only the model worker is stood in.
 */
import { db } from '@sim/db'
import type { PersonalApiKeyScope } from '@sim/db/personal-api-key-scopes'
import {
  apiKey,
  auditLog,
  copilotChats,
  copilotMessages,
  member,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  organization,
  organizationMemberActivityDaily,
  permissionGroup,
  user,
} from '@sim/db/schema'
import { authMock, authMockFns } from '@sim/testing'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import {
  mothershipHeadlessLifecycleMock,
  mothershipHeadlessLifecycleMockFns,
} from '@sim/testing/mocks/mothership-headless-lifecycle.mock'
import { generateId } from '@sim/utils/id'
import { and, count, eq, inArray, isNull } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/mothership/application/load-search-integrations', () => ({
  loadCopilotSearchIntegrations: async () => '{"connections":[],"available":[]}',
}))
/** Copies the conversation the model worker holds, which no test has. */
vi.mock('@/lib/mothership/chat/fork-worker', () => ({
  copyWorkerConversation: async () => undefined,
  discardWorkerConversation: async () => undefined,
}))
vi.mock('@/lib/mothership/request/session/explicit-abort', () => ({
  requestExplicitStreamAbort: async () => undefined,
}))
vi.mock('@/lib/mothership/request/lifecycle/headless', () => mothershipHeadlessLifecycleMock)
const afterResponses = vi.hoisted(() => [] as Promise<void>[])
vi.mock('@/lib/core/utils/after-response', () => ({
  afterResponse: (task: () => Promise<void>) => void afterResponses.push(task()),
}))

import {
  asciiJson,
  call,
  MCP_HEADERS,
  mcpToolCall,
  type RouteCall,
} from '@/lib/api-key/__integration__/route-call'
import { hashApiKey } from '@/lib/api-key/crypto'
import { getSimMcpUrl } from '@/lib/api/mcp/urls'
import { hashOAuthToken } from '@/lib/auth/oauth-access-token'
import { OAUTH_ACCESS_TOKEN_PREFIX } from '@/lib/auth/oauth-provider'
import { forkChat } from '@/lib/mothership/chat/application/fork'
import { listRecallChats } from '@/lib/mothership/chat/application/read-recall-chats'
import { listMothershipChats } from '@/lib/mothership/chat/list-mothership-chats'
import type { CopilotLifecycleOptions } from '@/lib/mothership/request/lifecycle/run'
import { abortActiveStream } from '@/lib/mothership/request/session/abort'
import type { OrchestratorResult, StreamEvent } from '@/lib/mothership/request/types'
import { flushMemberActivity } from '@/lib/organizations/member-activity/record'
import { GET as listCopilotChats } from '@/app/api/copilot/chats/route'
import { POST as simMcpPost } from '@/app/api/mcp/route'
import { POST as searchMcpPost } from '@/app/api/mcp/search/organizations/[organizationId]/route'
import { POST as askAssistant } from '@/app/api/v2/organizations/[organizationId]/assistant/route'
import { getSearchMcpUrl } from '@/ee/sim-search/lib/mcp/urls'

const { mockRunHeadlessCopilotLifecycle: mockRun } = mothershipHeadlessLifecycleMockFns
const userId = generateId()
const colleagueId = generateId()
const organizationId = generateId()
const oauthClientId = generateId()
let key = ''

const QUESTION = 'Who owns the launch checklist?'
const URL_ONE = 'https://docs.example/one'
const CITED = 'Dana <source>{"id":"document:one"}</source>.'
const ANSWER = `Dana [1](<${URL_ONE}>).`
const evidence = {
  success: true,
  data: {
    results: [
      {
        citationId: 'document:one',
        citationUrl: URL_ONE,
        documentName: 'Launch checklist',
        documentId: 'live_one',
      },
    ],
  },
}

function answered(content = CITED): OrchestratorResult {
  return {
    success: true,
    content,
    contentBlocks: [],
    toolCalls: [{ id: 'search', name: 'search_workspace', status: 'success', result: evidence }],
  }
}

const event = (type: 'text' | 'tool', payload: object) => ({ type, payload }) as StreamEvent
const writes = (text: string) => event('text', { channel: 'assistant', text })
const searches = [
  event('tool', { phase: 'call', toolCallId: 'search', toolName: 'search_workspace' }),
  event('tool', {
    phase: 'result',
    toolCallId: 'search',
    toolName: 'search_workspace',
    success: true,
    output: evidence,
  }),
]

/** Stands in for the worker, sending `events` as it runs. */
function runs(events: StreamEvent[], finish: (signal?: AbortSignal) => unknown = () => answered()) {
  mockRun.mockImplementationOnce(async (_payload: unknown, options: CopilotLifecycleOptions) => {
    for (const sent of events) await options.onEvent?.(sent)
    return finish(options.abortSignal)
  })
}

const cancelledWhenStopped = (signal?: AbortSignal) =>
  new Promise((resolve) => {
    const stop = () => resolve({ ...answered(''), success: false, cancelled: true })
    if (signal?.aborted) stop()
    signal?.addEventListener('abort', stop, { once: true })
  })

async function seedKey(scopes: PersonalApiKeyScope[], owner = userId): Promise<string> {
  const raw = `sk-sim-fixture-${generateId()}`
  await db.insert(apiKey).values({
    id: generateId(),
    userId: owner,
    name: `Fixture ${generateId()}`,
    key: raw,
    keyHash: hashApiKey(raw),
    type: 'personal',
    access: scopes.includes('api:write') ? 'write' : 'read',
    scopes,
  })
  return raw
}

async function seedToken(scope: string, resource: string | null): Promise<string> {
  const raw = generateId()
  await db.insert(oauthAccessToken).values({
    id: generateId(),
    token: hashOAuthToken(raw),
    clientId: oauthClientId,
    userId,
    scopes: [scope],
    resource,
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 3_600_000),
  })
  return `${OAUTH_ACCESS_TOKEN_PREFIX}${raw}`
}

const PATH = `/api/v2/organizations/${organizationId}/assistant`
interface Answer {
  content: string
  citations: object[]
  chatId: string
  conversationUrl?: string
}

const ask = (body: object = {}, credential: Pick<RouteCall, 'key' | 'bearer'> = { key }) =>
  call(askAssistant, PATH, {
    ...credential,
    params: { organizationId },
    body: { query: QUESTION, ...body },
  })

async function answerTo(body: object = {}): Promise<Answer> {
  const response = await ask(body)
  expect(response.status, response.text).toBe(200)
  return (response.body as { data: Answer }).data
}

const askThroughMcp = (args: object) =>
  call(searchMcpPost, `/api/mcp/search/organizations/${organizationId}`, {
    key,
    headers: MCP_HEADERS,
    params: { organizationId },
    body: mcpToolCall('chat', { query: QUESTION, ...args }),
  })

type Sent = { type: string; content?: string; data?: Answer; code?: string; error?: string }

const eventsOf = (text: string) =>
  text
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as Sent)

/** What a client that follows the events holds before the last one. */
const readAs = (events: Sent[]) =>
  events.reduce(
    (held, { type, content }) => (type === 'reset' ? '' : type === 'chunk' ? held + content : held),
    ''
  )

const errorCode = (body: unknown) => (body as { error: { code: string } }).error.code
const refusalCode = (body: unknown) =>
  (body as { error: { details?: { code?: string } } }).error.details?.code

/** Every place that shows a person their chats, and whether this one is there. */
async function shownIn(chatId: string): Promise<Record<string, boolean>> {
  const owner = { organizationId }
  const has = (chats: { id: string }[]) => chats.some(({ id }) => id === chatId)
  const everyChat = (await call(listCopilotChats, '/api/copilot/chats')).body as {
    chats: { id: string }[]
  }
  const history = await call(searchMcpPost, `/api/mcp/search/organizations/${organizationId}`, {
    key,
    headers: MCP_HEADERS,
    params: { organizationId },
    body: mcpToolCall('list_my_chat_history', {}),
  })
  expect(history.text).toContain('questions')
  return {
    chatList: has(await listMothershipChats(userId, owner)),
    everyChat: has(everyChat.chats),
    recall: has(
      await listRecallChats({
        userId,
        owner,
        excludeChatId: generateId(),
        includePlanChats: true,
        limit: 100,
      })
    ),
    history: history.text.includes(chatId),
  }
}

const SHOWN = { chatList: true, everyChat: true, recall: true, history: true }
const HIDDEN = { chatList: false, everyChat: false, recall: false, history: false }

const auditEntries = (raw: string) =>
  db
    .select({ id: apiKey.id })
    .from(apiKey)
    .where(eq(apiKey.keyHash, hashApiKey(raw)))
    .then(async ([{ id }]) =>
      (await db.select().from(auditLog).where(eq(auditLog.resourceId, organizationId))).filter(
        ({ metadata }) => (metadata as { keyId?: string }).keyId === id
      )
    )

/** The person's chats, without the ones a failed first question took with it. */
const keptChats = () =>
  db
    .select({ id: copilotChats.id })
    .from(copilotChats)
    .where(and(eq(copilotChats.userId, userId), isNull(copilotChats.deletedAt)))

const chatCount = async () =>
  (
    await db
      .select({ chats: count() })
      .from(copilotChats)
      .where(and(eq(copilotChats.userId, userId)))
  )[0].chats

describe('the REST Assistant endpoint', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      [userId, colleagueId].map((id) => ({
        id,
        name: 'Assistant API fixture',
        email: `${id}@assistant-api.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(organization).values({
      id: organizationId,
      name: 'Assistant API',
      slug: `assistant-api-${organizationId}`,
    })
    await db.insert(member).values([
      { id: generateId(), userId, organizationId, role: 'member' },
      { id: generateId(), userId: colleagueId, organizationId, role: 'owner' },
    ])
    await db.insert(permissionGroup).values({
      id: generateId(),
      organizationId,
      name: 'Default',
      createdBy: colleagueId,
      isDefault: true,
      config: { allowSearchApi: true },
    })
    await db.insert(oauthClient).values({
      id: oauthClientId,
      clientId: oauthClientId,
      name: 'Assistant API fixture',
      public: true,
      tokenEndpointAuthMethod: 'none',
      grantTypes: ['authorization_code'],
      redirectUris: ['http://127.0.0.1/callback'],
    })
    await db.insert(oauthConsent).values({
      id: generateId(),
      clientId: oauthClientId,
      userId,
      scopes: ['api:read', 'search:read'],
      createdAt: now,
      updatedAt: now,
    })
  })

  beforeEach(async () => {
    key = await seedKey(['assistant:use'])
    mockRun.mockReset()
    mockRun.mockResolvedValue(answered())
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: userId, name: 'Fixture', email: `${userId}@assistant-api.test` },
      session: { id: 'fixture-session' },
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await Promise.allSettled(afterResponses.splice(0))
    await db.delete(copilotChats).where(inArray(copilotChats.userId, [userId, colleagueId]))
  })

  afterAll(async () => {
    await flushMemberActivity()
    await db.delete(auditLog).where(eq(auditLog.resourceId, organizationId))
    await db.delete(oauthClient).where(eq(oauthClient.clientId, oauthClientId))
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(inArray(user.id, [userId, colleagueId]))
    await db.$client.end()
  })

  it('answers with its sources, and continues the conversation by its chatId', async () => {
    const first = await answerTo()
    expect(first).toEqual({
      content: ANSWER,
      citations: [
        { id: 'document:one', title: 'Launch checklist', url: URL_ONE, documentId: 'live_one' },
      ],
      chatId: expect.any(String),
    })
    const second = await answerTo({ query: 'Since when?', chatId: first.chatId })
    expect(second.chatId).toBe(first.chatId)
    const messages = await db
      .select({ role: copilotMessages.role })
      .from(copilotMessages)
      .where(eq(copilotMessages.chatId, first.chatId))
    expect(messages).toHaveLength(4)
  })

  it('passes the question and its filters to the Assistant', async () => {
    await answerTo({ source: 'slack', startDate: '2026-06-01T00:00:00Z' })
    expect(mockRun.mock.calls[0][0]).toMatchObject({ message: QUESTION, mode: 'assistant' })
    expect(JSON.stringify(mockRun.mock.calls[0][0])).toContain('"source":"slack"')
  })

  describe('saveChat', () => {
    it('keeps a chat out of every list unless asked to save it', async () => {
      const unsaved = await answerTo()
      expect(await shownIn(unsaved.chatId)).toEqual(HIDDEN)
      expect(unsaved).not.toHaveProperty('conversationUrl')

      await db
        .update(copilotChats)
        .set({ deletedAt: new Date() })
        .where(eq(copilotChats.id, unsaved.chatId))
      expect(await listMothershipChats(userId, { organizationId }, 'archived')).toEqual([])

      const saved = await answerTo({ saveChat: true })
      expect(await shownIn(saved.chatId)).toEqual(SHOWN)
      expect(saved.conversationUrl).toContain(`/o/${organizationId}/chat/${saved.chatId}`)
    })

    it('labels a saved chat as the API’s in chat history', async () => {
      await answerTo({ saveChat: true })
      const history = await call(searchMcpPost, `/api/mcp/search/organizations/${organizationId}`, {
        key,
        headers: MCP_HEADERS,
        params: { organizationId },
        body: mcpToolCall('list_my_chat_history', {}),
      })
      expect(history.text).toContain('\\"surface\\":\\"api\\"')
    })

    it('lists a chat once a follow-up saves it, and never hides it again', async () => {
      const { chatId } = await answerTo()
      expect((await answerTo({ chatId, saveChat: false })).conversationUrl).toBeUndefined()
      expect(await shownIn(chatId)).toEqual(HIDDEN)
      expect((await answerTo({ chatId, saveChat: true })).conversationUrl).toContain(chatId)
      expect(await shownIn(chatId)).toEqual(SHOWN)
      for (const body of [{ chatId }, { chatId, saveChat: false }])
        expect((await answerTo(body)).conversationUrl).toContain(chatId)
      expect(await shownIn(chatId)).toEqual(SHOWN)
    })

    it('lists a fork of an unsaved chat', async () => {
      const { chatId } = await answerTo()
      const [last] = await db
        .select({ id: copilotMessages.messageId })
        .from(copilotMessages)
        .where(and(eq(copilotMessages.chatId, chatId), eq(copilotMessages.role, 'assistant')))
      const fork = await forkChat.execute({
        principal: createSessionPrincipal({ userId }),
        input: { chatId, upToMessageId: last.id },
      })
      expect(await shownIn(fork.id)).toEqual(SHOWN)
      expect(await shownIn(chatId)).toEqual(HIDDEN)
    })

    it('lists an unsaved chat once Search MCP continues it', async () => {
      const { chatId } = await answerTo()
      expect((await askThroughMcp({ chatId })).text).toContain('conversationUrl')
      expect(await shownIn(chatId)).toEqual(SHOWN)
    })

    it('leaves the chats of the Search MCP tool as they are', async () => {
      expect((await askThroughMcp({})).text).toContain('conversationUrl')
      const [chat] = await db
        .select({ id: copilotChats.id, config: copilotChats.config })
        .from(copilotChats)
        .where(eq(copilotChats.userId, userId))
      expect(chat.config).toEqual({ surface: 'search_mcp' })
      expect(mockRun.mock.calls[0][1]).not.toHaveProperty('memberActivitySurface')
      expect(await shownIn(chat.id)).toEqual(SHOWN)
    })
  })

  describe('streaming', () => {
    it('sends the answer as it is written, then the same answer whole', async () => {
      runs([writes('Let me look.'), ...searches, writes('Dana <sou'), writes(CITED.slice(9))])
      const response = await ask({ stream: true })
      expect(response.status).toBe(200)
      const events = eventsOf(response.text)
      expect(events.map(({ type }) => type)).toEqual([
        'heartbeat',
        'chunk',
        'reset',
        'chunk',
        'chunk',
        'final',
      ])
      const { data } = events.at(-1) ?? {}
      expect(data).toMatchObject({ content: ANSWER, citations: [{ url: URL_ONE }] })
      expect(readAs(events)).toBe(data?.content)
      expect(await shownIn(data?.chatId ?? '')).toEqual(HIDDEN)
    })

    it('reaches the caller before the answer is finished, and keeps a quiet stream alive', async () => {
      const beats: (() => void)[] = []
      const every = globalThis.setInterval
      vi.spyOn(globalThis, 'setInterval').mockImplementation(((run: () => void, ms?: number) => {
        if (ms === 15_000) beats.push(run)
        return every(run, ms)
      }) as typeof setInterval)
      let finish = (_result: OrchestratorResult) => {}
      runs([writes('Dana')], () => new Promise((resolve) => (finish = resolve)))

      const { reader, next } = await openStream()
      expect((await next()).type).toBe('heartbeat')
      expect(await next()).toEqual({ type: 'chunk', content: 'Dana' })
      beats[0]()
      expect((await next()).type).toBe('heartbeat')
      finish(answered('Dana.'))
      expect(await next()).toEqual({ type: 'chunk', content: '.' })
      expect((await next()).type).toBe('final')
      expect((await reader.read()).done).toBe(true)
    })

    it('stops the Assistant when the caller disconnects', async () => {
      let stopped = false
      runs([writes('Dana')], async (signal) => {
        const result = await cancelledWhenStopped(signal)
        stopped = true
        return result
      })
      const { reader, next } = await openStream()
      await next()
      expect(stopped).toBe(false)
      await reader.cancel()
      await vi.waitFor(() => expect(stopped).toBe(true))
      await vi.waitFor(async () => expect(await auditEntries(key)).toHaveLength(1))
      expect((await auditEntries(key))[0].metadata).toMatchObject({ status: 'failed' })
      await vi.waitFor(async () => expect(await keptChats()).toEqual([]))
    })

    it('keeps the status of a question refused before the Assistant starts', async () => {
      const missing = await ask({ stream: true, chatId: generateId() })
      expect(missing.status).toBe(404)
      expect(errorCode(missing.body)).toBe('NOT_FOUND')
      expect(mockRun).not.toHaveBeenCalled()
    })
  })

  async function openStream() {
    const request = new NextRequest(`http://localhost:3000${PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'x-forwarded-for': '127.0.0.1',
      },
      body: JSON.stringify({ query: QUESTION, stream: true }),
    })
    const response = await askAssistant(request, { params: Promise.resolve({ organizationId }) })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/x-ndjson')
    /** One person's answer, which no cache may keep and no proxy may buffer to compress. */
    expect(response.headers.get('cache-control')).toBe('private, no-store, no-transform')
    if (!response.body) throw new Error('No stream')
    const reader = response.body.getReader()
    const next = async (): Promise<Sent> =>
      JSON.parse(new TextDecoder().decode((await reader.read()).value))
    return { reader, next }
  }

  describe('failures', () => {
    const CARD =
      '<usage_upgrade>{"reason":"usage_limit","action":"increase_limit","message":"Your cap is reached."}</usage_upgrade>'

    it.each<[string, () => void, number, string, string]>([
      [
        'a spent usage limit',
        () => runs([writes(CARD)], () => answered(CARD)),
        402,
        'USAGE_LIMIT_EXCEEDED',
        'Your cap is reached.',
      ],
      [
        'a limit reached part way through an answer',
        () => runs([writes('Dana')], () => answered(`Dana ${CARD}`)),
        402,
        'USAGE_LIMIT_EXCEEDED',
        'Your cap is reached.',
      ],
      [
        'a worker that fails',
        () => runs([writes('Da')], () => ({ ...answered(''), success: false, error: 'secret' })),
        500,
        'INTERNAL_ERROR',
        'Internal server error',
      ],
      [
        'an answer that takes too long',
        () => {
          const after = globalThis.setTimeout
          vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) =>
            after(run, ms === 5 * 60 * 1000 ? 100 : ms)) as typeof setTimeout)
          runs([], cancelledWhenStopped)
        },
        503,
        'SERVICE_UNAVAILABLE',
        'did not finish within 5 minutes',
      ],
    ])(
      'reports %s alike in both modes, and keeps no chat',
      async (_name, arrange, status, code, says) => {
        arrange()
        const whole = await ask()
        expect(whole.status, whole.text).toBe(status)
        expect(errorCode(whole.body)).toBe(code)
        expect(whole.text).toContain(says)

        vi.restoreAllMocks()
        mockRun.mockReset()
        arrange()
        const streamed = await ask({ stream: true })
        expect(streamed.status).toBe(200)
        const last = eventsOf(streamed.text).at(-1)
        expect(last).toMatchObject({ type: 'error', code })
        expect(last?.error).toContain(says)
        expect(streamed.text).not.toContain('usage_upgrade')

        expect(await keptChats()).toEqual([])
      }
    )

    it.each([
      ['stopped in the app', false, 409, 'CONFLICT', 'This answer was stopped'],
      ['whose asker was removed', true, 404, 'NOT_FOUND', 'Organization not found'],
    ] as const)(
      'reports an answer %s, in both modes',
      async (_name, removed, status, code, says) => {
        const asked = async (body: object) => {
          mockRun.mockReset()
          runs([writes('Dana')], cancelledWhenStopped)
          const answer = ask(body)
          await vi.waitFor(() => expect(mockRun).toHaveBeenCalledOnce())
          const [membership] = removed
            ? await db.delete(member).where(eq(member.userId, userId)).returning()
            : []
          try {
            const [[, { simRequestId }]] = mockRun.mock.calls as [
              [unknown, CopilotLifecycleOptions],
            ]
            await abortActiveStream(simRequestId ?? '')
            return await answer
          } finally {
            if (membership) await db.insert(member).values(membership)
          }
        }
        const whole = await asked({})
        expect(whole.status, whole.text).toBe(status)
        expect(errorCode(whole.body)).toBe(code)
        expect(whole.text).toContain(says)
        const last = eventsOf((await asked({ stream: true })).text).at(-1)
        expect(last).toMatchObject({ type: 'error', code })
        expect(last?.error).toContain(says)
      }
    )

    it('refuses an answer its links push over the size limit, in both modes', async () => {
      const results = [
        { citationId: 'document:one', citationUrl: `${URL_ONE}/${'x'.repeat(2000)}` },
      ]
      mockRun.mockResolvedValue({
        ...answered('<source>{"id":"document:one"}</source> '.repeat(600)),
        toolCalls: [
          {
            id: 'search',
            name: 'search_workspace',
            status: 'success',
            result: { success: true, data: { results } },
          },
        ],
      })
      const whole = await ask()
      expect(whole.status).toBe(413)
      const streamed = await ask({ stream: true })
      expect(eventsOf(streamed.text).map(({ type }) => type)).toEqual(['heartbeat', 'error'])
      expect(eventsOf(streamed.text).at(-1)?.code).toBe(errorCode(whole.body))
      await vi.waitFor(async () => expect(await auditEntries(key)).toHaveLength(2))
      for (const { metadata } of await auditEntries(key))
        expect(metadata).toMatchObject({ status: 'failed' })
    })

    it('does not mistake an answer about the upgrade tag for a spent limit', async () => {
      const content = 'Sim writes <usage_upgrade>a card</usage_upgrade> there.'
      mockRun.mockResolvedValueOnce(answered(content))
      expect((await answerTo()).content).toBe(content)
    })

    it('refuses a second question while the first is being answered', async () => {
      const { chatId } = await answerTo()
      let finish = (_result: OrchestratorResult) => {}
      runs([], () => new Promise((resolve) => (finish = resolve)))
      const first = ask({ chatId })
      await vi.waitFor(() => expect(mockRun).toHaveBeenCalledTimes(2))
      for (const stream of [false, true]) expect((await ask({ chatId, stream })).status).toBe(409)
      finish(answered())
      expect((await first).status).toBe(200)
    })

    it('accepts the largest question and filters the contract allows', async () => {
      const documentIds = Array.from({ length: 20 }, () => 'é'.repeat(4000))
      const { chatId } = await answerTo()
      const response = await call(askAssistant, PATH, {
        key,
        params: { organizationId },
        rawBody: asciiJson({
          query: 'é'.repeat(8192),
          chatId,
          documentIds,
          source: 'é'.repeat(100),
          sortBy: 'relevance',
          startDate: '2026-06-01T00:00:00.000+00:00',
          endDate: '2026-06-02T00:00:00.000+00:00',
          modifiedAfter: '2026-06-01T00:00:00.000+00:00',
          modifiedBefore: '2026-06-02T00:00:00.000+00:00',
          stream: false,
          saveChat: false,
        }),
      })
      expect(response.status, response.text.slice(0, 500)).toBe(200)
      expect(mockRun.mock.lastCall?.[0]).toMatchObject({ message: 'é'.repeat(8192) })
    })

    it('names the media type when the body is not JSON', async () => {
      const refused = await call(askAssistant, PATH, {
        key,
        params: { organizationId },
        rawBody: 'query=who',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      })
      expect(refused.status).toBe(415)
      expect(errorCode(refused.body)).toBe('UNSUPPORTED_MEDIA_TYPE')
    })

    it.each([
      ['no question', { query: ' ' }],
      ['an unknown field', { saveChats: true }],
      ['a filter of the wrong type', { source: 7 }],
    ])('rejects %s before anything runs', async (_name, body) => {
      const before = await chatCount()
      expect((await ask(body)).status).toBe(400)
      expect(mockRun).not.toHaveBeenCalled()
      expect(await chatCount()).toBe(before)
    })
  })

  describe('who may ask', () => {
    it('needs the Assistant scope', async () => {
      for (const scopes of [['search:read'], ['api:write']] satisfies PersonalApiKeyScope[][]) {
        const refused = await ask({}, { key: await seedKey(scopes) })
        expect(refused.status).toBe(403)
        expect(refusalCode(refused.body)).toBe('API_KEY_SCOPE_REQUIRED')
      }
    })

    it('needs the Search API permission, checked on every call', async () => {
      const set = (allowSearchApi: boolean) =>
        db
          .update(permissionGroup)
          .set({ config: { allowSearchApi } })
          .where(eq(permissionGroup.organizationId, organizationId))
      await set(false)
      try {
        const refused = await ask()
        expect(refused.status).toBe(403)
        expect(refusalCode(refused.body)).toBe('PERMISSION_GROUP_CAPABILITY_BLOCKED')
      } finally {
        await set(true)
      }
      expect((await ask()).status).toBe(200)
    })

    it('continues only the caller’s own conversation', async () => {
      const { chatId } = await answerTo()
      const other = await ask({ chatId }, { key: await seedKey(['assistant:use'], colleagueId) })
      expect(other.status).toBe(404)
    })

    it('takes the OAuth tokens Search MCP takes, and is not offered through Sim MCP', async () => {
      for (const bearer of [
        await seedToken('api:read', null),
        await seedToken('search:read', getSearchMcpUrl(organizationId)),
      ])
        expect((await ask({}, { bearer })).status).toBe(200)
      const simMcpBound = await seedToken('api:read', getSimMcpUrl())
      expect((await ask({}, { bearer: simMcpBound })).status).toBe(401)
      const through = await call(simMcpPost, '/api/mcp', {
        bearer: simMcpBound,
        headers: MCP_HEADERS,
        body: mcpToolCall('call_write_operation', {
          operation: 'askOrganizationAssistant',
          params: { organizationId },
          body: { query: QUESTION },
        }),
      })
      expect(through.text).toContain('Unknown operation')
    })
  })

  it('leaves one audit entry and one API use per answer', async () => {
    await flushMemberActivity()
    const mine = eq(organizationMemberActivityDaily.userId, userId)
    await db.delete(organizationMemberActivityDaily).where(mine)

    await answerTo()
    await ask({ stream: true, saveChat: true })
    runs([], () => ({ ...answered(''), success: false }))
    await ask()

    await vi.waitFor(async () => expect(await auditEntries(key)).toHaveLength(3))
    const entries = await auditEntries(key)
    expect(entries.map(({ metadata }) => (metadata as { status: string }).status).sort()).toEqual([
      'failed',
      'succeeded',
      'succeeded',
    ])
    for (const entry of entries) {
      expect(entry.metadata).toMatchObject({ kind: 'assistant' })
      expect(JSON.stringify(entry)).not.toContain('launch')
    }

    await flushMemberActivity()
    const activity = await db
      .select({
        surface: organizationMemberActivityDaily.surface,
        uses: organizationMemberActivityDaily.eventCount,
      })
      .from(organizationMemberActivityDaily)
      .where(mine)
    expect(activity).toEqual([{ surface: 'api', uses: 2 }])
    /** The integrations it searches count as API use too. */
    for (const [, options] of mockRun.mock.calls)
      expect(options).toMatchObject({ memberActivitySurface: 'api' })
  })
})
