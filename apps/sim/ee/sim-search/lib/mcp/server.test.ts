import type { CallToolResult } from '@modelcontextprotocol/server'
import {
  createPersonalApiKeyPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { apiServerRoutesMock } from '@sim/testing/mocks/api-server-routes.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { urlsMockFns } from '@sim/testing/mocks/urls.mock'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  tools: new Map<
    string,
    (
      input: Record<string, unknown>,
      ctx: { mcpReq: { signal: AbortSignal } }
    ) => Promise<CallToolResult>
  >(),
  configs: new Map<
    string,
    { description: string; inputSchema: { parse: (input: unknown) => unknown } }
  >(),
  liveSearch: vi.fn(),
  liveRead: vi.fn(),
  chat: vi.fn(),
  rateLimit: vi.fn(),
  afterResponse: vi.fn<(task: () => Promise<void>) => void>(),
  recordActivity: vi.fn(),
  recordSearchRequest: vi.fn(),
  listPeople: vi.fn(),
  getPerson: vi.fn(),
  searchExperts: vi.fn(),
}))
vi.mock('@/ee/sim-search/application/experts', () => ({
  searchExperts: { execute: hoisted.searchExperts },
}))
vi.mock('@/lib/people/application/use-cases', () => ({
  listPeople: {
    operation: { id: 'organization.people.list', personalApiKeyScopes: ['search:read'] },
    execute: hoisted.listPeople,
  },
  getPerson: { execute: hoisted.getPerson },
}))
/** Who a key call is audited for is proved against PostgreSQL in `scoped-keys.integration.ts`. */
vi.mock('@/lib/knowledge/application/api-key-audit', () => ({
  withApiKeyCallAudit: (_call: unknown, run: () => Promise<unknown>) => run(),
}))
vi.mock('@/lib/core/utils/after-response', () => ({ afterResponse: hoisted.afterResponse }))
vi.mock('@/lib/billing/search-requests/record', () => ({
  recordSearchRequest: hoisted.recordSearchRequest,
}))
vi.mock('@/ee/sim-search/lib/mcp/activity', () => ({
  recordOrganizationSearchMcpActivity: hoisted.recordActivity,
}))
vi.mock('@modelcontextprotocol/server', () => ({
  McpServer: class {
    registerTool(
      name: string,
      config: { description: string; inputSchema: { parse: (input: unknown) => unknown } },
      run: (
        input: Record<string, unknown>,
        ctx: { mcpReq: { signal: AbortSignal } }
      ) => Promise<CallToolResult>
    ) {
      hoisted.tools.set(name, run)
      hoisted.configs.set(name, config)
    }
  },
}))
vi.mock('@/lib/api/server/routes/v2-json-route', () => ({
  ...apiServerRoutesMock,
  v2RateLimits: { publicApi: { enforce: hoisted.rateLimit } },
}))
vi.mock('@/lib/knowledge/live/application', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/knowledge/live/application')>()),
  searchLiveKnowledge: { execute: hoisted.liveSearch },
  readLiveDocument: { execute: hoisted.liveRead },
}))
vi.mock('@/ee/sim-search/application/chat', () => ({
  organizationSearchChat: { execute: hoisted.chat },
}))

import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  LIVE_DATE_ORDER_MESSAGE,
  LIVE_MORE_RANKED_BELOW_MESSAGE,
  LIVE_NOT_STARTED_MESSAGE,
  LIVE_OVER_ACCOUNT_LIMIT_MESSAGE,
} from '@/lib/knowledge/live/application'
import { NO_PEOPLE_MATCH_NOTE } from '@/lib/people/directory-lookup'
import { createKnowledgeMcpServer } from '@/ee/sim-search/lib/mcp/server'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const mocks = hoisted
const retrieval = { status: 'complete', timedOutLegs: [] }

urlsMockFns.mockGetBaseUrl.mockReturnValue('https://sim.example')

const principal = createPersonalApiKeyPrincipal({
  userId: 'person-1',
  scopes: ['search:read', 'assistant:use'],
})
const auth = {
  principal,
  keyType: 'personal' as const,
  keyExpiresAt: null,
  rateLimitSubjectIds: ['person-1'] as const,
  rateLimitSubscription: null,
}
const request = new NextRequest('http://localhost/api/mcp/search/organizations/org-1')
function create() {
  createKnowledgeMcpServer({ organizationId: 'org-1', request, auth })
}
function call(tool: string, input: Record<string, unknown>, signal = new AbortController().signal) {
  const run = mocks.tools.get(tool)
  if (!run) throw new Error(`Missing tool ${tool}`)
  return run(input, { mcpReq: { signal } })
}

beforeEach(() => {
  mocks.tools.clear()
  mocks.configs.clear()
  mocks.rateLimit.mockReset().mockResolvedValue(null)
  mocks.liveSearch.mockResolvedValue({ results: [], retrieval })
  mocks.chat.mockResolvedValue({ content: 'An answer', citations: [] })
})

describe('live organization Search MCP', () => {
  const documentId = `live:${'a'.repeat(500)}`
  const document = {
    documentId,
    knowledgeBaseId: '',
    documentName: 'Release notes',
    sourceUrl: 'https://example.com/notes',
    sourceModifiedAt: '2026-09-22T10:00:00Z',
    connectorType: 'google_drive',
    content: 'Live evidence',
    chunkIndex: 0,
  }
  const coverage = {
    backend: 'live',
    accounts: [
      { accountId: 'account-1', provider: 'google_drive', status: 'partial', nextCursor: 'page-2' },
    ],
    guidance: 'Use nativeQueries to continue.',
  }
  beforeEach(() => {
    mocks.liveSearch.mockResolvedValue({
      results: [document],
      live: coverage,
      retrieval: { status: 'partial', timedOutLegs: [] },
    })
    mocks.liveRead.mockResolvedValue({
      ...document,
      knowledgeBaseName: 'Drive',
      chunks: [
        {
          chunkIndex: 0,
          content: 'More evidence',
          startOffset: 8000,
          endOffset: 16000,
          totalCharacters: 20000,
        },
      ],
      hasMore: true,
      next: { startChunkIndex: 0, startOffset: 16000 },
    })
  })

  it.each(['search', 'read_document'])(
    'does not return live %s content after an authorization denial',
    async (tool) => {
      create()
      const backend = tool === 'search' ? mocks.liveSearch : mocks.liveRead
      backend.mockRejectedValueOnce(new OrchestrationError('forbidden', 'Access denied'))
      const result = await call(tool, tool === 'search' ? { query: 'release' } : { documentId })
      expect(result).toEqual({ isError: true, content: [{ type: 'text', text: 'Access denied' }] })
    }
  )

  it.each([
    [{ query: 'release' }, 30],
    [{ query: 'release', topK: 12 }, 12],
    [{ query: 'release', source: 'slack' }, 20],
    [{ query: 'release', sortBy: 'relevance' }, 30],
    [{ query: 'release', sortBy: 'newest' }, 20],
    [
      {
        query: 'release',
        nativeQueries: [{ provider: 'slack', accountId: 'account-1', query: 'release' }],
      },
      20,
    ],
    [{ query: '', startDate: '2026-09-01T00:00:00Z' }, 20],
  ])('searches %o for up to %i previews', async (input, topK) => {
    create()
    mocks.liveSearch.mockClear()
    await call('search', input)
    expect(mocks.liveSearch).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ topK }) })
    )
  })

  const textOf = (result: CallToolResult) => {
    const [part] = result.content
    if (part?.type !== 'text') throw new Error('Expected a text result')
    return JSON.parse(part.text) as Record<string, unknown> & { results?: unknown[] }
  }

  it('returns each search fact once and keeps facts that differ', async () => {
    create()
    const message = {
      documentId: 'live:message',
      documentName: '#release',
      sourceUrl: 'https://example.slack.com/archives/C1/p1',
      sourceModifiedAt: '2026-09-22T10:00:00.000Z',
      sourceDate: '2026-09-22T10:00:00Z',
      sourceContainerName: '#release',
      sourceContainerUrl: 'https://example.slack.com/archives/C1',
      connectorType: 'slack',
      author: null,
      content: 'Shipping Friday',
      chunkIndex: 0,
    }
    const event = {
      documentId: 'live:event',
      documentName: 'Launch review',
      sourceUrl: 'https://calendar.example.com/event',
      sourceModifiedAt: '2026-09-20T08:00:00.000Z',
      sourceDate: '2026-09-25T16:00:00Z',
      sourceContainerName: 'Team calendar',
      connectorType: 'google_calendar',
      author: 'organizer@example.com',
      content: 'Launch review',
      chunkIndex: 0,
    }
    mocks.liveSearch.mockResolvedValueOnce({
      results: [message, event],
      live: coverage,
      retrieval,
    })
    const { results } = textOf(await call('search', { query: 'launch' }))
    expect(results).toEqual([
      {
        documentId: 'live:message',
        title: '#release',
        citationUrl: 'https://example.slack.com/archives/C1/p1',
        sourceDate: '2026-09-22T10:00:00Z',
        sourceContainerUrl: 'https://example.slack.com/archives/C1',
        connectorType: 'slack',
        content: 'Shipping Friday',
      },
      {
        documentId: 'live:event',
        title: 'Launch review',
        citationUrl: 'https://calendar.example.com/event',
        sourceModifiedAt: '2026-09-20T08:00:00.000Z',
        sourceDate: '2026-09-25T16:00:00Z',
        sourceContainerName: 'Team calendar',
        author: 'organizer@example.com',
        connectorType: 'google_calendar',
      },
    ])
  })

  it('states each repeated account status once and flags the entries that carried it', async () => {
    create()
    const moreBelow = LIVE_MORE_RANKED_BELOW_MESSAGE
    const dateOrder = LIVE_DATE_ORDER_MESSAGE
    const deadline = LIVE_NOT_STARTED_MESSAGE
    const overLimit = LIVE_OVER_ACCOUNT_LIMIT_MESSAGE
    const emptyPage = 'No readable matches on this page.'
    const unconnected = 'No connection with this provider is configured.'
    mocks.liveSearch.mockResolvedValueOnce({
      results: [],
      retrieval: { status: 'partial', timedOutLegs: [] },
      live: {
        backend: 'live',
        accounts: [
          {
            accountId: 'a1',
            provider: 'slack',
            displayName: 'Slack',
            status: 'partial',
            message: `${dateOrder} ${moreBelow}`,
          },
          {
            accountId: 'a2',
            provider: 'gmail',
            queryIndex: 1,
            displayName: 'Mail',
            status: 'partial',
            message: `Page note. ${dateOrder} ${emptyPage} ${moreBelow}`,
            nextCursor: 'c2',
          },
          {
            accountId: 'a3',
            provider: 'notion',
            displayName: 'Notion',
            status: 'timeout',
            message: deadline,
          },
          {
            accountId: 'a4',
            provider: 'linear',
            displayName: 'Linear',
            status: 'unavailable',
            message: overLimit,
          },
          {
            accountId: '',
            provider: 'jira',
            queryIndex: 2,
            displayName: 'jira',
            status: 'reconnect',
            message: unconnected,
          },
          { accountId: 'a5', provider: 'jira', displayName: 'jira', status: 'ok' },
        ],
        guidance: 'Use nativeQueries to continue.',
      },
    })
    const { live, retrieval: projected } = textOf(await call('search', { query: 'launch' }))
    expect(projected).toEqual({ status: 'partial' })
    expect(live).toEqual({
      notes: {
        moreBelow,
        dateOrderPartial: dateOrder,
        notSearchedByDeadline: deadline,
        notSearchedOverLimit: overLimit,
      },
      accounts: [
        {
          accountId: 'a1',
          displayName: 'Slack',
          provider: 'slack',
          status: 'partial',
          moreBelow: true,
          dateOrderPartial: true,
        },
        {
          accountId: 'a2',
          displayName: 'Mail',
          provider: 'gmail',
          queryIndex: 1,
          status: 'partial',
          nextCursor: 'c2',
          message: `Page note. ${emptyPage}`,
          moreBelow: true,
          dateOrderPartial: true,
        },
        {
          accountId: 'a3',
          displayName: 'Notion',
          provider: 'notion',
          status: 'timeout',
          notSearchedByDeadline: true,
        },
        {
          accountId: 'a4',
          displayName: 'Linear',
          provider: 'linear',
          status: 'unavailable',
          notSearchedOverLimit: true,
        },
        { provider: 'jira', queryIndex: 2, status: 'reconnect', message: unconnected },
        { accountId: 'a5', displayName: 'jira', provider: 'jira', status: 'ok' },
      ],
      guidance: 'Use nativeQueries to continue.',
    })
  })

  it('rejects a date filter that is not an ISO datetime with an offset', () => {
    create()
    for (const tool of ['search', 'chat'])
      expect(() =>
        mocks.configs.get(tool)?.inputSchema.parse({ query: 'launch', startDate: '2026-09-01' })
      ).toThrow()
  })

  it('returns a read document title and link once', async () => {
    create()
    const read = textOf(await call('read_document', { documentId }))
    expect(read).toMatchObject({ title: 'Release notes', citationUrl: 'https://example.com/notes' })
    expect(read).not.toHaveProperty('documentName')
    expect(read).not.toHaveProperty('sourceUrl')
    expect(read).not.toHaveProperty('citationId')
  })

  it.each(['search', 'read_document'])(
    'refuses live %s content with incomplete secret provenance',
    async (tool) => {
      create()
      const backend = tool === 'search' ? mocks.liveSearch : mocks.liveRead
      backend.mockImplementationOnce(
        async ({ input }: { input: { resultSecretRegistry: ResolvedSecretTraceRegistry } }) => {
          input.resultSecretRegistry.markIncomplete('source-provenance-incomplete')
          return tool === 'search' ? { results: [document], retrieval } : document
        }
      )
      const result = await call(tool, tool === 'search' ? { query: 'release' } : { documentId })
      expect(result.isError).toBe(true)
      expect(result.content).toEqual([
        {
          type: 'text',
          text: 'Document secret provenance is unavailable. The content cannot be returned safely.',
        },
      ])
    }
  )
})

describe('batched document reads', () => {
  const readResult = (documentId: string) => ({
    documentId,
    knowledgeBaseId: '',
    knowledgeBaseName: 'Drive',
    documentName: documentId,
    sourceUrl: `https://example.com/${documentId}`,
    connectorType: 'google_drive',
    chunks: [],
    hasMore: false,
    next: null,
  })
  const parsedBody = (result: CallToolResult) => {
    const [part] = result.content
    if (part?.type !== 'text') throw new Error('Expected a text result')
    return JSON.parse(part.text) as { documents: Record<string, unknown>[] }
  }

  it('reports an unreadable document in its place and returns the others', async () => {
    create()
    mocks.liveRead.mockImplementation(async ({ input }: { input: { documentId: string } }) => {
      if (input.documentId === 'gone') throw new OrchestrationError('not_found', 'Document moved')
      if (input.documentId === 'broken') throw new Error('private backend detail')
      return readResult(input.documentId)
    })
    const result = await call('read_document', { documentIds: ['a', 'gone', 'broken', 'b'] })
    expect(result.isError).toBeUndefined()
    expect(parsedBody(result).documents).toEqual([
      expect.objectContaining({ documentId: 'a', title: 'a' }),
      { documentId: 'gone', error: 'Document moved' },
      { documentId: 'broken', error: 'Unable to read this document. Please try again.' },
      expect.objectContaining({ documentId: 'b', title: 'b' }),
    ])
  })

  it('charges the rate limit once per distinct document', async () => {
    create()
    mocks.liveRead.mockImplementation(async ({ input }: { input: { documentId: string } }) =>
      readResult(input.documentId)
    )
    await call('read_document', { documentIds: ['a', 'b', 'a'] })
    expect(mocks.rateLimit).toHaveBeenCalledWith(request, auth, expect.anything(), 2)
    expect(mocks.liveRead).toHaveBeenCalledTimes(2)
  })

  it('reads at most five documents from providers at once, in request order', async () => {
    create()
    let inFlight = 0
    let peak = 0
    mocks.liveRead.mockImplementation(async ({ input }: { input: { documentId: string } }) => {
      inFlight++
      peak = Math.max(peak, inFlight)
      const laterFinishesFirst = 10 - Number(input.documentId.slice('doc-'.length))
      for (let tick = 0; tick < laterFinishesFirst; tick++) await Promise.resolve()
      inFlight--
      return readResult(input.documentId)
    })
    const ids = Array.from({ length: 10 }, (_, index) => `doc-${index}`)
    const result = await call('read_document', { documentIds: ids })
    expect(peak).toBe(5)
    expect(parsedBody(result).documents.map((document) => document.documentId)).toEqual(ids)
  })

  it('reads nothing when the batch exceeds the remaining rate limit', async () => {
    create()
    mocks.rateLimit.mockResolvedValueOnce(new Response(null, { status: 429 }))
    expect((await call('read_document', { documentIds: ['a', 'b'] })).isError).toBe(true)
    expect(mocks.liveRead).not.toHaveBeenCalled()
  })

  it.each([
    [{ documentId: 'a', documentIds: ['b'] }],
    [{}],
    [{ documentIds: ['a'], startOffset: 8000 }],
  ])('rejects ambiguous read input %j', (input) => {
    create()
    expect(() => mocks.configs.get('read_document')?.inputSchema.parse(input)).toThrow()
  })
})

describe('organization Search MCP tools', () => {
  it('does not return content denied by the canonical document ACL operation', async () => {
    create()
    mocks.liveRead.mockRejectedValueOnce(new OrchestrationError('not_found', 'Document not found'))
    const result = await call('read_document', {
      documentId: 'foreign-document',
    })
    expect(result).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Document not found' }],
    })
  })
  it('does not expose cached success after a later membership or policy denial', async () => {
    create()
    await call('search', { query: 'first', topK: 10 })
    mocks.liveSearch.mockRejectedValueOnce(
      new OrchestrationError('forbidden', 'Knowledge access is disabled')
    )
    expect((await call('search', { query: 'second', topK: 10 })).isError).toBe(true)
    expect(mocks.liveSearch).toHaveBeenCalledTimes(2)
  })

  it('does not return partial metadata when the chunk read is denied', async () => {
    create()
    mocks.liveRead.mockRejectedValueOnce(new OrchestrationError('not_found', 'Document not found'))
    expect(await call('read_document', { documentId: 'doc-1' })).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Document not found' }],
    })
  })
})

describe('organization chat', () => {
  it('offers no chat history to a workspace API key, which acts for no person', () => {
    createKnowledgeMcpServer({
      organizationId: 'org-1',
      request,
      auth: { ...auth, principal: createWorkspaceApiKeyPrincipal(), keyType: 'workspace' },
    })
    expect(mocks.tools.has('list_my_chat_history')).toBe(false)
    expect(mocks.tools.has('search_experts')).toBe(false)
    expect(mocks.tools.has('list_my_activity')).toBe(false)
    expect(mocks.configs.get('search')?.description).not.toContain('Other tools')
  })
  it('charges an expert search once per account it searches', async () => {
    create()
    mocks.searchExperts.mockImplementation(
      async ({ input }: { input: { admitReads: (accounts: number) => Promise<void> } }) => {
        await input.admitReads(3)
        return { experts: [], sources: [], coverage: 'complete' }
      }
    )
    expect((await call('search_experts', { query: 'billing' })).isError).toBeUndefined()
    expect(mocks.rateLimit.mock.calls.map((args) => args[3])).toEqual([undefined, 2])
  })
  it('does not run when rate limited', async () => {
    create()
    mocks.rateLimit.mockResolvedValueOnce(new Response(null, { status: 429 }))
    expect((await call('chat', { query: 'answer' })).isError).toBe(true)
    expect(mocks.chat).not.toHaveBeenCalled()
  })
  it('does not leak backend failures', async () => {
    create()
    mocks.chat.mockRejectedValueOnce(new Error('private backend detail'))
    const result = await call('chat', { query: 'answer' })
    expect(result).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Unable to complete this operation. Please try again.' }],
    })
  })
})

describe('MCP tool completion records', () => {
  it('records a returned tool error as an error even though the HTTP transport can succeed', async () => {
    create()
    const result = await call('read_document', {})
    expect(result.isError).toBe(true)
    expect(getMockLogger('KnowledgeMcp').info).toHaveBeenCalledExactlyOnceWith(
      'Knowledge MCP tool completed',
      expect.objectContaining({ toolName: 'read_document', outcome: 'error' })
    )
  })

  it('records an authorization failure without including the query or error message', async () => {
    create()
    mocks.liveSearch.mockRejectedValueOnce(
      new OrchestrationError('forbidden', 'Private denial reason')
    )
    await call('search', { query: 'private query' })
    expect(getMockLogger('KnowledgeMcp').info).toHaveBeenCalledExactlyOnceWith(
      'Knowledge MCP tool completed',
      {
        toolName: 'search',
        operation: 'knowledge.search',
        organizationId: 'org-1',
        userId: 'person-1',
        outcome: 'error',
        durationMs: expect.any(Number),
      }
    )
  })
})

describe('failed Search MCP calls', () => {
  /** What Next.js gives a request's signal, and rejects with, when its client disconnects. */
  const responseAborted = () => Object.assign(new Error(), { name: 'ResponseAborted' })

  it('logs no error for a search the client abandoned', async () => {
    create()
    const client = new AbortController()
    mocks.liveSearch.mockImplementationOnce(async () => {
      client.abort(responseAborted())
      throw new DOMException('This operation was aborted', 'AbortError')
    })
    const result = await call('search', { query: 'release' }, client.signal)
    expect(result.isError).toBe(true)
    expect(getMockLogger('KnowledgeMcp').error).not.toHaveBeenCalled()
  })

  it('logs no error when the disconnect surfaces before the signal aborts', async () => {
    create()
    mocks.liveSearch.mockRejectedValueOnce(responseAborted())
    expect((await call('search', { query: 'release' })).isError).toBe(true)
    expect(getMockLogger('KnowledgeMcp').error).not.toHaveBeenCalled()
  })

  it('still logs a search that failed while the client waited', async () => {
    create()
    mocks.liveSearch.mockRejectedValueOnce(new Error('private backend detail'))
    expect((await call('search', { query: 'release' })).isError).toBe(true)
    expect(getMockLogger('KnowledgeMcp').error).toHaveBeenCalledWith(
      'Knowledge MCP operation failed',
      expect.objectContaining({ operation: 'knowledge.search' })
    )
  })
})

describe('Search request records', () => {
  const recorded = () => mocks.recordSearchRequest.mock.calls.map(([request]) => request.outcome)

  it('records a call Sim declined as refused, keeping it an error in the activity record', async () => {
    create()
    mocks.liveSearch.mockRejectedValueOnce(new OrchestrationError('forbidden', 'Denied'))
    await call('search', { query: 'launch' })
    expect(recorded()).toEqual(['refused'])
    expect(getMockLogger('KnowledgeMcp').info).toHaveBeenCalledWith(
      'Knowledge MCP tool completed',
      expect.objectContaining({ outcome: 'error' })
    )
  })

  it('records no request for a call the rate limit turned away before it started', async () => {
    create()
    mocks.rateLimit.mockResolvedValueOnce(new Response(null, { status: 429 }))
    await call('search', { query: 'launch' })
    expect(mocks.liveSearch).not.toHaveBeenCalled()
    expect(recorded()).toEqual([])
  })

  it('records a call that reached the rate limit partway through', async () => {
    create()
    mocks.rateLimit
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
    mocks.searchExperts.mockImplementation(
      async ({ input }: { input: { admitReads: (accounts: number) => Promise<void> } }) => {
        await input.admitReads(3)
        return { experts: [], sources: [], coverage: 'complete' }
      }
    )
    await call('search_experts', { query: 'billing' })
    expect(recorded()).toEqual(['rate_limited'])
  })
})

describe('people lookup', () => {
  const person = (memberId: string, name: string, title: string | null) => ({
    memberId,
    userId: null,
    name,
    email: `${memberId}@example.test`,
    image: null,
    title,
    department: null,
    location: null,
    startDate: null,
    timezone: null,
    costCenter: null,
    division: null,
    employeeType: null,
    slackUserId: null,
    slackTeamId: null,
    manager: null,
    managerMemberId: null,
    directorySource: null,
    joinedAt: null,
  })
  async function lookUp(input: Record<string, unknown>) {
    createKnowledgeMcpServer({ organizationId: 'org-1', request, auth, searchPeople: true })
    const [part] = (await call('search_people', input)).content
    if (part?.type !== 'text') throw new Error('Expected text content')
    return JSON.parse(part.text) as Record<string, unknown>
  }

  it('answers a query that finds one person with their reporting line in the same call', async () => {
    mocks.listPeople.mockResolvedValueOnce({
      data: [person('report', 'Ada Report', 'Engineer')],
      nextCursorKeys: null,
    })
    mocks.getPerson.mockResolvedValueOnce({
      person: person('report', 'Ada Report', 'Engineer'),
      chain: [person('lead', 'Grace Lead', 'Director')],
      reports: [],
      totalReports: 0,
      orgSize: 0,
    })
    expect(await lookUp({ query: 'ada' })).toEqual({
      person: {
        personId: 'report',
        name: 'Ada Report',
        title: 'Engineer',
        email: 'report@example.test',
        managerChain: [{ personId: 'lead', name: 'Grace Lead', title: 'Director' }],
        totalDirectReports: 0,
        totalOrgSize: 0,
      },
    })
  })

  it('points a query that matches no one at search for people outside the organization', async () => {
    mocks.listPeople.mockResolvedValueOnce({ data: [], nextCursorKeys: null })
    expect(await lookUp({ query: 'outside contact' })).toEqual({
      people: [],
      note: NO_PEOPLE_MATCH_NOTE,
    })
  })
})
