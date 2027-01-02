import {
  Client,
  type ListChangedHandlers,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/client/validators/ajv'
import { Client as LegacyClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport as LegacyStreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { McpServer } from '@modelcontextprotocol/server'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import {
  MockV2ApiKeyUnauthenticatedError,
  V2_OPERATION_RATE_LIMIT_ALLOWED,
  V2_PREAUTH_RATE_LIMIT_ALLOWED,
  v2ApiKeyAuthModuleMock,
  v2RateLimiterModuleMock,
  v2RouteMocks,
} from '@sim/testing/mocks/v2-route.mock'
import { isRecordLike } from '@sim/utils/object'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

vi.mock('@/lib/api/server/routes/v2-api-key-auth', () => v2ApiKeyAuthModuleMock)
vi.mock('@/lib/core/rate-limiter', () => v2RateLimiterModuleMock)

import { createSimMcpHandlers } from '@/lib/api/mcp/route-handler'
import { getBaseUrl } from '@/lib/core/utils/urls'

const routeHandlerLogger = getMockLogger('RouteHandler')

const MODERN = '2026-07-28'
const BASE = getBaseUrl()
const URL_ = new URL(`${BASE}/api/mcp`)
const handlers = createSimMcpHandlers()
const auth = {
  principal: {
    kind: 'personal_api_key' as const,
    userId: 'user-1',
    keyId: 'key-1',
    access: 'write' as const,
  },
  rateLimitSubjectIds: ['api-key:key-1', 'user:user-1'] as const,
  rateLimitSubscription: null,
  keyType: 'personal' as const,
  keyExpiresAt: null,
}
const readOnlyOAuth = {
  ...auth,
  principal: {
    kind: 'oauth_access_token' as const,
    userId: 'user-1',
    clientId: 'client-1',
    tokenId: 'token-1',
    scopes: ['api:read'],
    expiresAt: new Date(Date.now() + 60_000),
  },
  keyType: 'oauth_access_token' as const,
}
const HEADERS = { authorization: 'Bearer sk-sim-personal', 'x-forwarded-for': '203.0.113.7' }

/** Every HTTP exchange a client makes, answered by the real route handlers. */
function routeFetch(log: Array<{ method: string; rpc?: string; status: number }>) {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const request = new NextRequest(input instanceof Request ? input : new Request(input, init))
    const body = request.method === 'POST' ? await request.clone().json() : undefined
    const method = request.method as 'GET' | 'POST' | 'DELETE'
    const response = await handlers[method](request, undefined)
    log.push({ method, rpc: body?.method, status: response.status })
    return response
  }
}

function modernClient(mode: 'auto' | { pin: string }, listChanged?: ListChangedHandlers) {
  const log: Array<{ method: string; rpc?: string; status: number }> = []
  const client = new Client(
    { name: 'modern-test', version: '1.0.0' },
    { versionNegotiation: { mode }, listChanged }
  )
  const transport = new StreamableHTTPClientTransport(URL_, {
    fetch: routeFetch(log),
    requestInit: { headers: HEADERS },
  })
  return { client, transport, log }
}

function legacyClient() {
  const log: Array<{ method: string; rpc?: string; status: number }> = []
  const client = new LegacyClient({ name: 'legacy-test', version: '1.0.0' })
  const transport = new LegacyStreamableHTTPClientTransport(URL_, {
    fetch: routeFetch(log),
    requestInit: { headers: HEADERS },
  })
  return { client, transport, log }
}

/** A raw 2026-07-28 request: the version in the header and in the per-request envelope. */
function modernRpc(
  method: string,
  params: Record<string, unknown> = {},
  {
    version = MODERN,
    headers = HEADERS,
  }: { version?: string; headers?: Record<string, string> } = {}
) {
  return new NextRequest(URL_, {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-protocol-version': version,
      'mcp-method': method,
      ...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}),
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': version,
          'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '1.0.0' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  })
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

beforeEach(() => {
  v2RouteMocks.authenticate.mockResolvedValue(auth)
  v2RouteMocks.preauthRate.mockResolvedValue(V2_PREAUTH_RATE_LIMIT_ALLOWED)
  v2RouteMocks.operationRate.mockResolvedValue(V2_OPERATION_RATE_LIMIT_ALLOWED)
})

describe('Sim MCP protocol eras', () => {
  it('serves a negotiating 2026-07-28 client without a refused probe or an initialize', async () => {
    const { client, transport, log } = modernClient('auto')
    await client.connect(transport)
    try {
      expect(client.getProtocolEra()).toBe('modern')
      const { tools } = await client.listTools()
      expect(tools.map((tool) => tool.name)).toContain('call_read_operation')
      const result = await client.callTool({
        name: 'call_read_operation',
        arguments: { operation: 'getMeta' },
      })
      expect(result.isError).toBeFalsy()
      expect(log.every((exchange) => exchange.status < 400)).toBe(true)
      expect(log.map((exchange) => exchange.rpc)).not.toContain('initialize')
    } finally {
      await client.close()
    }
  })

  it('keeps serving a 2025-era client its initialize handshake and JSON answers', async () => {
    const { client, transport, log } = legacyClient()
    await client.connect(transport)
    try {
      expect(transport.protocolVersion).toBe('2025-11-25')
      const { tools } = await client.listTools()
      const result = await client.callTool({
        name: 'call_read_operation',
        arguments: { operation: 'getMeta' },
      })
      expect(result.isError).toBeFalsy()
      expect(tools.map((tool) => tool.name)).toEqual([
        'search_operations',
        'describe_operation',
        'call_read_operation',
        'call_write_operation',
        'execute_read_code',
        'execute_write_code',
      ])
      expect(log.filter((exchange) => exchange.method === 'POST').map((e) => e.rpc)).toEqual([
        'initialize',
        'notifications/initialized',
        'tools/list',
        'tools/call',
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
      const [{ tools: modernTools }, { tools: legacyTools }] = await Promise.all([
        modern.client.listTools(),
        legacy.client.listTools(),
      ])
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

  it('answers a 2025-era call to a tool it does not have as a tool error, as before', async () => {
    const { client, transport } = legacyClient()
    await client.connect(transport)
    try {
      const result = await client.callTool({ name: 'nope', arguments: {} })
      expect(result).toMatchObject({
        isError: true,
        content: [{ type: 'text', text: 'MCP error -32602: Tool nope not found' }],
      })
    } finally {
      await client.close()
    }
  })

  it('refuses a subscription stream, since the server is stateless and never pushes', async () => {
    const response = await handlers.POST(
      modernRpc('subscriptions/listen', { notifications: { toolsListChanged: true } }),
      undefined
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(await response.json()).toMatchObject({ id: 1, error: { code: -32603 } })
  })

  it('tells both eras its tool list never changes, so a client listening for changes opens no subscription', async () => {
    const modern = modernClient('auto', { tools: { onChanged: () => {} } })
    const legacy = legacyClient()
    await modern.client.connect(modern.transport)
    await legacy.client.connect(legacy.transport)
    try {
      expect(modern.client.getServerCapabilities()?.tools?.listChanged).toBe(false)
      expect(legacy.client.getServerCapabilities()?.tools?.listChanged).toBe(false)
      await modern.client.listTools()
      expect(modern.log.map((exchange) => exchange.rpc)).not.toContain('subscriptions/listen')
      expect(modern.log.every((exchange) => exchange.status < 400)).toBe(true)
    } finally {
      await modern.client.close()
      await legacy.client.close()
    }
  })

  it('answers an unknown protocol revision with the versions it serves, logged as expected', async () => {
    const response = await handlers.POST(
      modernRpc('tools/list', {}, { version: '2099-01-01' }),
      undefined
    )
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      error: { code: -32022, data: { supported: [MODERN], requested: '2099-01-01' } },
    })
    expect(routeHandlerLogger.warn).not.toHaveBeenCalled()
    expect(routeHandlerLogger.info).toHaveBeenCalledWith('Expected client error response', {
      status: 400,
      duration: expect.any(Number),
      errorCode: '-32022',
      errorReason: 'Bad Request: Unsupported protocol version',
      errorDetail: '2099-01-01',
      expected: true,
    })
  })

  it('answers a message whose envelope it cannot read as a 2025-era server does, so the client falls back', async () => {
    const request = new NextRequest(URL_, {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-protocol-version': MODERN,
        ...HEADERS,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    const response = await handlers.POST(request, undefined)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      error: { code: -32000, message: expect.stringContaining('Unsupported protocol version') },
    })
    expect(routeHandlerLogger.warn).toHaveBeenCalledWith(
      'Client error response',
      expect.objectContaining({
        status: 400,
        errorReason: 'Bad Request: Unsupported protocol version',
        errorDetail: MODERN,
      })
    )
  })

  it('keeps the 2026-07-28 answer for a header that disagrees with the message, which the client corrects', async () => {
    const response = await handlers.POST(
      modernRpc('tools/list', {}, { headers: { ...HEADERS, 'mcp-method': 'tools/call' } }),
      undefined
    )
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { code: -32020 } })
  })

  it('points an unauthenticated 2026-07-28 probe at the protected-resource metadata', async () => {
    v2RouteMocks.authenticate.mockRejectedValue(new MockV2ApiKeyUnauthenticatedError())
    const response = await handlers.POST(
      modernRpc('server/discover', {}, { headers: {} }),
      undefined
    )
    expect(response.status).toBe(401)
    expect(response.headers.get('WWW-Authenticate')).toBe(
      `Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource/api/mcp", scope="api:read api:write"`
    )
  })

  it('asks a read-only OAuth token to step up before a 2026-07-28 write call runs', async () => {
    v2RouteMocks.authenticate.mockResolvedValue(readOnlyOAuth)
    const response = await handlers.POST(
      modernRpc(
        'tools/call',
        { name: 'call_write_operation', arguments: { operation: 'createTable' } },
        { headers: { authorization: 'Bearer sim_oat_read_only' } }
      ),
      undefined
    )
    expect(response.status).toBe(403)
    expect(response.headers.get('WWW-Authenticate')).toBe(
      `Bearer error="insufficient_scope", resource_metadata="${BASE}/.well-known/oauth-protected-resource/api/mcp", scope="api:write"`
    )
  })
})
