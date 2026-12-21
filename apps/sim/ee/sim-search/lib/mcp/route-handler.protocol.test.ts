import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/client/validators/ajv'
import { Client as LegacyClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport as LegacyStreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { McpServer } from '@modelcontextprotocol/server'
import { member } from '@sim/db/schema'
import { queueTableRows, resetDbChainMock } from '@sim/testing'
import { createPersonalApiKeyPrincipal } from '@sim/testing/factories/principal.factory'
import { createRouteContext } from '@sim/testing/helpers/http'
import { credentialGroupsServiceMock } from '@sim/testing/mocks/credential-groups-service.mock'
import {
  knowledgeAvailabilityMock,
  knowledgeAvailabilityMockFns,
} from '@sim/testing/mocks/knowledge-availability.mock'
import { knowledgeBaseUseCasesMock } from '@sim/testing/mocks/knowledge-base-use-cases.mock'
import { knowledgeContextsMock } from '@sim/testing/mocks/knowledge-contexts.mock'
import { knowledgeEmbeddingsMock } from '@sim/testing/mocks/knowledge-embeddings.mock'
import { knowledgeServiceMock } from '@sim/testing/mocks/knowledge-service.mock'
import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import { rateLimiterMock } from '@sim/testing/mocks/rate-limiter.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { simSearchConnectorsMock } from '@sim/testing/mocks/sim-search-connectors.mock'
import { urlsMockFns } from '@sim/testing/mocks/urls.mock'
import { v2ApiKeyAuthModuleMock, v2RouteMocks } from '@sim/testing/mocks/v2-route.mock'
import { isRecordLike } from '@sim/utils/object'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

const mocks = vi.hoisted(() => ({ index: vi.fn(), liveSearch: vi.fn() }))
vi.mock('@/lib/api/server/routes/v2-api-key-auth', () => v2ApiKeyAuthModuleMock)
vi.mock('@/lib/core/rate-limiter', () => rateLimiterMock)
/** Who a key call is audited for is proved against PostgreSQL in `scoped-keys.integration.ts`. */
vi.mock('@/lib/knowledge/application/api-key-audit', () => ({
  withApiKeyCallAudit: (_call: unknown, run: () => Promise<unknown>) => run(),
}))
vi.mock('@/lib/core/utils/after-response', () => ({ afterResponse: vi.fn() }))
vi.mock('@/ee/sim-search/lib/mcp/activity', () => ({
  recordOrganizationSearchMcpActivity: vi.fn(),
}))
vi.mock('@/lib/knowledge/application/contexts', () => knowledgeContextsMock)
vi.mock('@/lib/knowledge/application/billing', () => ({
  resolveKnowledgeAttributedUserId: (principal: { userId: string }) => principal.userId,
}))
vi.mock('@/lib/knowledge/search/search-index', () => ({ findSearchIndex: mocks.index }))
vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)
vi.mock('@/lib/credential-groups/service', () => credentialGroupsServiceMock)
vi.mock('@/lib/knowledge/service', () => knowledgeServiceMock)
vi.mock('@/lib/knowledge/embeddings', () => knowledgeEmbeddingsMock)
vi.mock('@/lib/knowledge/application/knowledge-bases', () => knowledgeBaseUseCasesMock)
vi.mock('@/lib/knowledge/application/connectors', () => ({
  createKnowledgeConnector: { execute: vi.fn() },
}))
vi.mock('@/lib/knowledge/application/connector-access', () => ({
  startKnowledgeConnectorMemberEnrollment: { execute: vi.fn() },
}))
vi.mock('@/lib/knowledge/access/availability', () => knowledgeAvailabilityMock)
vi.mock('@/connectors/registry', () => ({ CONNECTOR_META_REGISTRY: {} }))
vi.mock('@/lib/knowledge/connectors/search-connectors', () => simSearchConnectorsMock)
vi.mock('@/ee/sim-search/live/application', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/ee/sim-search/live/application')>()),
  searchLiveKnowledge: { execute: mocks.liveSearch },
}))

import { readResponseError } from '@/lib/core/utils/response-error'
import { createKnowledgeMcpHandlers } from '@/ee/sim-search/lib/mcp/route-handler'

urlsMockFns.mockGetBaseUrl.mockReturnValue('http://localhost')

const handlers = createKnowledgeMcpHandlers()
const principal = createPersonalApiKeyPrincipal({
  userId: 'person-1',
  scopes: ['search:read', 'assistant:use'],
})

const SEARCH_MCP_URL = new URL('http://localhost/api/mcp/search/organizations/org-1')
const CREDENTIAL = { 'x-api-key': 'personal-key', 'x-forwarded-for': '127.0.0.1' }
const MODERN = '2026-07-28'

/** Answers a client's HTTP exchanges with the real route, recording each JSON-RPC method and status. */
function routeFetch(log: Array<{ rpc?: string; status: number }>) {
  return async (input: string | URL | Request, init?: RequestInit) => {
    queueTableRows(member, [{ role: 'member' }])
    const request = new NextRequest(input instanceof Request ? input : new Request(input, init))
    const body = request.method === 'POST' ? await request.clone().json() : undefined
    const method = request.method as 'GET' | 'POST' | 'DELETE'
    const response = await handlers[method](
      request,
      createRouteContext({ organizationId: 'org-1' })
    )
    log.push({ rpc: body?.method, status: response.status })
    return response
  }
}

function modernClient(
  mode: 'auto' | { pin: string },
  log: Array<{ rpc?: string; status: number }> = []
) {
  const client = new Client(
    { name: 'modern-test', version: '1.0.0' },
    { versionNegotiation: { mode } }
  )
  const transport = new StreamableHTTPClientTransport(SEARCH_MCP_URL, {
    fetch: routeFetch(log),
    requestInit: { headers: CREDENTIAL },
  })
  return { client, transport }
}

function legacyClient() {
  const client = new LegacyClient({ name: 'legacy-test', version: '1.0.0' })
  const transport = new LegacyStreamableHTTPClientTransport(SEARCH_MCP_URL, {
    fetch: routeFetch([]),
    requestInit: { headers: CREDENTIAL },
  })
  return { client, transport }
}

/** Each era's tools with the schema dialect and task-support declarations set aside. */
function withoutEraDeclarations(tools: Array<Record<string, unknown>>) {
  return tools.map(({ execution, inputSchema, outputSchema, ...tool }) => ({
    ...tool,
    inputSchema: withoutDialect(inputSchema),
    ...(outputSchema ? { outputSchema: withoutDialect(outputSchema) } : {}),
  }))
}

function withoutDialect(schema: unknown) {
  if (!isRecordLike(schema)) return schema
  const { $schema, ...rest } = schema
  return rest
}

/** Compiles every tool schema the way a 2026-07-28 client does, choosing the engine by dialect. */
function compileEverySchema(tools: Array<{ inputSchema: object; outputSchema?: object }>) {
  const validator = new AjvJsonSchemaValidator()
  for (const tool of tools) {
    validator.getValidator(tool.inputSchema)
    if (tool.outputSchema) validator.getValidator(tool.outputSchema)
  }
}

/** What v1 of the SDK listed for a registered schema: its draft-07 conversion. */
function v1JsonSchema(schema: unknown, io: 'input' | 'output') {
  if (!(schema instanceof z.ZodType)) throw new Error('Expected a zod schema')
  return z.toJSONSchema(schema, { target: 'draft-7', io })
}

/** Each 2025-era listed schema is exactly what v1 of the SDK emitted for the registered schema. */
function expectV1Schemas(
  tools: Array<{ name: string; inputSchema: object; outputSchema?: object }>,
  registerTool: {
    mock: {
      calls: Array<[string, { inputSchema?: unknown; outputSchema?: unknown }, ...unknown[]]>
    }
  }
) {
  const registered = new Map(registerTool.mock.calls.map(([name, config]) => [name, config]))
  for (const tool of tools) {
    const config = registered.get(tool.name)
    expect(tool.inputSchema).toEqual(v1JsonSchema(config?.inputSchema, 'input'))
    if (config?.outputSchema) {
      expect(tool.outputSchema).toEqual(v1JsonSchema(config.outputSchema, 'output'))
    }
  }
}

/** Posts one message over the real route, SDK transport, and Search MCP server. */
function post(body: unknown, headers: Record<string, string> = {}) {
  return handlers.POST(
    createMockRequest({
      method: 'POST',
      url: 'http://localhost/api/mcp/search/organizations/org-1',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'x-forwarded-for': '127.0.0.1',
        'x-api-key': 'personal-key',
        ...headers,
      },
      body,
    }),
    createRouteContext({ organizationId: 'org-1' })
  )
}

async function callTool(name: string, args: Record<string, unknown>) {
  const response = await post({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  })
  return { status: response.status, body: await response.json() }
}

function callSearch(args: Record<string, unknown>) {
  return callTool('search', args)
}

function searchedInput() {
  const call = mocks.liveSearch.mock.lastCall?.[0]
  if (!call) throw new Error('Expected the search use case to run')
  return call.input
}

beforeEach(() => {
  resetDbChainMock()
  v2RouteMocks.authenticate.mockResolvedValue({
    principal,
    keyType: 'personal',
    keyExpiresAt: null,
    rateLimitSubjectIds: ['person-1'],
    rateLimitSubscription: null,
  })
  permissionGroupsResolveMockFns.mockGetUserPermissionConfigForOrganization.mockResolvedValue(null)
  knowledgeAvailabilityMockFns.mockRequireOrganizationSearchAvailable.mockResolvedValue(undefined)
  mocks.index.mockResolvedValue({ id: 'index-1' })
  mocks.liveSearch.mockResolvedValue({
    results: [],
    retrieval: { status: 'complete', timedOutLegs: [] },
    live: { backend: 'live', accounts: [], guidance: '' },
  })
  queueTableRows(member, [{ role: 'member' }])
})

describe('Search MCP tool arguments with one possible reading', () => {
  it('searches without native queries when the client sends an empty nativeQueries list', async () => {
    const { body } = await callSearch({ query: 'release notes', nativeQueries: [] })
    expect(body.result?.isError).not.toBe(true)
    expect(searchedInput().nativeQueries).toBeUndefined()
  })

  it('treats a null optional native query field as omitted', async () => {
    const { body } = await callSearch({
      query: 'release',
      nativeQueries: [{ provider: 'jira', query: 'text ~ "release"', kind: null }],
    })
    expect(body.result?.isError).not.toBe(true)
    expect(searchedInput().nativeQueries).toEqual([{ provider: 'jira', query: 'text ~ "release"' }])
  })

  it('applies filters every native query carries alike as the search filters', async () => {
    const { body } = await callSearch({
      query: 'release',
      nativeQueries: [
        {
          provider: 'gmail',
          query: 'subject:release',
          startDate: '2026-10-01T00:00:00-07:00',
          sortBy: 'newest',
        },
        {
          provider: 'slack',
          query: 'release',
          startDate: '2026-10-01T00:00:00-07:00',
          sortBy: 'newest',
        },
      ],
    })
    expect(body.result?.isError).not.toBe(true)
    const input = searchedInput()
    expect(input.filters).toMatchObject({
      startDate: '2026-10-01T00:00:00-07:00',
      sortBy: 'newest',
    })
    expect(input.nativeQueries).toEqual([
      { provider: 'gmail', query: 'subject:release' },
      { provider: 'slack', query: 'release' },
    ])
  })

  it('reads a top-level provider as the source filter', async () => {
    const { body } = await callSearch({ query: 'standup', provider: 'google_calendar' })
    expect(body.result?.isError).not.toBe(true)
    expect(searchedInput().filters).toMatchObject({ source: 'google_calendar' })
  })

  it.each([
    ['carry different values', '2026-09-01T00:00:00Z'],
    ['do not all carry it', undefined],
  ])('still rejects native queries whose dates %s, rather than choosing one', async (_, other) => {
    const { body } = await callSearch({
      query: 'release',
      nativeQueries: [
        { provider: 'gmail', query: 'release', startDate: '2026-10-01T00:00:00Z' },
        { provider: 'slack', query: 'release', ...(other ? { startDate: other } : {}) },
      ],
    })
    expect(JSON.stringify(body)).toContain('startDate')
    expect(mocks.liveSearch).not.toHaveBeenCalled()
  })

  it('still rejects a top-level provider that names no provider', async () => {
    const { body } = await callSearch({ query: 'standup', provider: 'Google Calendar' })
    expect(JSON.stringify(body)).toContain('provider')
    expect(mocks.liveSearch).not.toHaveBeenCalled()
  })

  it.each(['constructor', 'toString', '__proto__'])(
    'answers a call to the unknown tool %s with an MCP error, not a server error',
    async (name) => {
      const { status, body } = await callTool(name, {})
      expect(status).toBe(200)
      expect(JSON.stringify(body)).toContain(name)
    }
  )
})

describe('Search MCP refusals name their reason on the route log line', () => {
  it('names an unsupported protocol revision and the version a client asked for', async () => {
    const response = await post(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2099-01-01',
            'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '1.0.0' },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      },
      { 'mcp-protocol-version': '2099-01-01', 'mcp-method': 'tools/list' }
    )
    expect(response.status).toBe(400)
    expect(readResponseError(response)).toEqual({
      errorCode: '-32022',
      errorReason: 'Bad Request: Unsupported protocol version',
      errorDetail: '2099-01-01',
      expected: true,
    })
  })

  it('names a 2025-era version header it does not speak as a client error, as before', async () => {
    const response = await post(
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { 'mcp-protocol-version': '2024-01-01' }
    )
    expect(response.status).toBe(400)
    expect(readResponseError(response)).toEqual({
      errorCode: '-32000',
      errorReason: 'Bad Request: Unsupported protocol version',
      errorDetail: '2024-01-01',
    })
  })

  it('names a JSON-RPC batch as a body that is not an object', async () => {
    const response = await post([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }])
    expect(response.status).toBe(400)
    expect(readResponseError(response)).toEqual({
      errorCode: 'BAD_REQUEST',
      errorField: 'body',
      errorReason: 'invalid_type',
    })
  })
})

describe('Search MCP protocol eras', () => {
  it('serves a negotiating 2026-07-28 client without a refused probe or an initialize', async () => {
    const log: Array<{ rpc?: string; status: number }> = []
    const { client, transport } = modernClient('auto', log)
    await client.connect(transport)
    try {
      expect(client.getProtocolEra()).toBe('modern')
      const result = await client.callTool({ name: 'search', arguments: { query: 'release' } })
      expect(result.isError).not.toBe(true)
      expect(searchedInput().query).toBe('release')
      expect(log).toEqual([
        { rpc: 'server/discover', status: 200 },
        { rpc: 'tools/call', status: 200 },
      ])
    } finally {
      await client.close()
    }
  })

  it('lists the same tools to both eras, each in its own schema dialect', async () => {
    const registerTool = vi.spyOn(McpServer.prototype, 'registerTool')
    const modern = modernClient({ pin: MODERN })
    const legacy = legacyClient()
    await modern.client.connect(modern.transport)
    await legacy.client.connect(legacy.transport)
    try {
      const { tools: modernTools } = await modern.client.listTools()
      const { tools: legacyTools } = await legacy.client.listTools()
      expect(legacyTools.map((tool) => tool.name)).toContain('search')
      for (const tool of legacyTools) {
        expect(tool.inputSchema.$schema).toBe('http://json-schema.org/draft-07/schema#')
        expect(tool.execution).toEqual({ taskSupport: 'forbidden' })
      }
      for (const tool of modernTools) {
        expect(tool.inputSchema.$schema).toBe('https://json-schema.org/draft/2020-12/schema')
      }
      expect(withoutEraDeclarations(modernTools)).toEqual(withoutEraDeclarations(legacyTools))
      compileEverySchema([...modernTools, ...legacyTools])
      expectV1Schemas(legacyTools, registerTool)
    } finally {
      await modern.client.close()
      await legacy.client.close()
    }
  })
})
