import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { Client as LegacyClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport as LegacyStreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'

/**
 * Connects a 2026-07-28 MCP client and a 2025-era MCP client to a running
 * app's Sim MCP server and, when an organization is given, its Search MCP
 * server, over real HTTP (SIM-1725). Proves a 2026-07-28 client reaches the
 * modern era with no refused probe, a 2025-era client keeps its `initialize`
 * handshake, both list the same tools, and the stateless servers refuse a
 * subscription stream and name the revisions they serve.
 *
 * Environment:
 * - `MCP_ERAS_E2E_BASE_URL`: the app's loopback origin, e.g. `http://localhost:3000`.
 * - `MCP_ERAS_E2E_API_KEY`: a personal API key (Search MCP needs `search:read`).
 * - `MCP_ERAS_E2E_ORGANIZATION_ID`: optional; also checks that organization's Search MCP server.
 * - `MCP_ERAS_E2E_REPORT_PATH`: optional; where the JSON report is written.
 */
const logger = createLogger('McpProtocolErasE2E')
const MODERN = '2026-07-28'

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

const baseUrl = new URL(requiredEnvironment('MCP_ERAS_E2E_BASE_URL'))
const apiKey = requiredEnvironment('MCP_ERAS_E2E_API_KEY')
const organizationId = process.env.MCP_ERAS_E2E_ORGANIZATION_ID
assert(['localhost', '127.0.0.1', '[::1]'].includes(baseUrl.hostname), 'Use a loopback app')
assert.equal(baseUrl.pathname, '/', 'App URL must be an origin without a path')

interface Exchange {
  rpc?: string
  status: number
  durationMs: number
}

const checks: { name: string; status: 'passed' | 'failed'; durationMs: number; error?: string }[] =
  []
const connections: Record<string, { era: string; exchanges: Exchange[]; totalMs: number }> = {}
const startedAt = new Date().toISOString()

async function check(name: string, run: () => Promise<void>) {
  const started = performance.now()
  try {
    await run()
    checks.push({ name, status: 'passed', durationMs: Math.round(performance.now() - started) })
    logger.info('Check passed', { name })
  } catch (error) {
    checks.push({
      name,
      status: 'failed',
      durationMs: Math.round(performance.now() - started),
      error: getErrorMessage(error),
    })
    process.exitCode = 1
    logger.error('Check failed', { name, error: getErrorMessage(error) })
  }
}

/** `fetch` that records each exchange's JSON-RPC method, status, and duration. */
function recordingFetch(log: Exchange[]) {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    const started = performance.now()
    const response = await fetch(input, init)
    log.push({
      rpc: isRecordLike(body) && typeof body.method === 'string' ? body.method : init?.method,
      status: response.status,
      durationMs: Math.round(performance.now() - started),
    })
    return response
  }
}

const DRAFT_07 = 'http://json-schema.org/draft-07/schema#'

function record(value: unknown): Record<string, unknown> {
  assert(isRecordLike(value), 'Expected a JSON object')
  return value
}

/** Tools with each era's schema dialect and task-support declarations set aside. */
function withoutEraDeclarations(tools: unknown[]) {
  return tools.map((tool) => {
    const { execution, inputSchema, outputSchema, ...rest } = record(tool)
    return {
      ...rest,
      inputSchema: withoutDialect(inputSchema),
      ...(outputSchema ? { outputSchema: withoutDialect(outputSchema) } : {}),
    }
  })
}

function withoutDialect(schema: unknown) {
  const { $schema, ...rest } = record(schema)
  return rest
}

const credential = { authorization: `Bearer ${apiKey}` }

/** One JSON-RPC request as a 2026-07-28 client sends it, at `version`. */
function modernPost(url: URL, method: string, version = MODERN, headers = credential) {
  return fetch(url, {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-protocol-version': version,
      'mcp-method': method,
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        ...(method === 'subscriptions/listen' ? { notifications: { toolsListChanged: true } } : {}),
        _meta: {
          'io.modelcontextprotocol/protocolVersion': version,
          'io.modelcontextprotocol/clientInfo': { name: 'mcp-eras-e2e', version: '1.0.0' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  })
}

async function checkServer(label: string, url: URL, readOnlyCall?: { name: string; args: object }) {
  const modernLog: Exchange[] = []
  const legacyLog: Exchange[] = []
  let modernTools: unknown
  let legacyTools: unknown

  await check(`${label}: a 2026-07-28 client connects with no refused probe`, async () => {
    const client = new Client(
      { name: 'mcp-eras-e2e', version: '1.0.0' },
      { versionNegotiation: { mode: 'auto' } }
    )
    const started = performance.now()
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        fetch: recordingFetch(modernLog),
        requestInit: { headers: credential },
      })
    )
    try {
      assert.equal(client.getProtocolEra(), 'modern')
      modernTools = (await client.listTools()).tools
      if (readOnlyCall) {
        const result = await client.callTool({
          name: readOnlyCall.name,
          arguments: { ...readOnlyCall.args },
        })
        assert.notEqual(result.isError, true, JSON.stringify(result.content))
      }
    } finally {
      await client.close()
    }
    connections[`${label} modern`] = {
      era: 'modern',
      exchanges: modernLog,
      totalMs: Math.round(performance.now() - started),
    }
    assert(
      modernLog.every((exchange) => exchange.status < 400),
      JSON.stringify(modernLog)
    )
    assert(!modernLog.some((exchange) => exchange.rpc === 'initialize'))
  })

  await check(`${label}: a 2025-era client keeps its initialize handshake`, async () => {
    const client = new LegacyClient({ name: 'mcp-eras-e2e-legacy', version: '1.0.0' })
    const transport = new LegacyStreamableHTTPClientTransport(url, {
      fetch: recordingFetch(legacyLog),
      requestInit: { headers: credential },
    })
    const started = performance.now()
    await client.connect(transport)
    try {
      assert(transport.protocolVersion?.startsWith('2025-'))
      legacyTools = (await client.listTools()).tools
      if (readOnlyCall) {
        const result = await client.callTool({
          name: readOnlyCall.name,
          arguments: { ...readOnlyCall.args },
        })
        assert.notEqual(result.isError, true, JSON.stringify(result.content))
      }
    } finally {
      await client.close()
    }
    connections[`${label} legacy`] = {
      era: 'legacy',
      exchanges: legacyLog,
      totalMs: Math.round(performance.now() - started),
    }
    assert.equal(legacyLog[0]?.rpc, 'initialize')
    assert(
      legacyLog.every((exchange) => exchange.status < 400 || exchange.status === 405),
      JSON.stringify(legacyLog)
    )
  })

  await check(`${label}: both eras list the same tools, each in its own dialect`, async () => {
    assert(Array.isArray(legacyTools) && legacyTools.length > 0)
    assert(Array.isArray(modernTools))
    for (const tool of legacyTools) {
      assert.equal(record(record(tool).inputSchema).$schema, DRAFT_07)
      assert.deepEqual(record(tool).execution, { taskSupport: 'forbidden' })
    }
    assert.deepEqual(withoutEraDeclarations(modernTools), withoutEraDeclarations(legacyTools))
  })

  await check(`${label}: a subscription stream is refused`, async () => {
    const response = await modernPost(url, 'subscriptions/listen')
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /application\/json/)
    const body = await response.json()
    assert.equal(body.error?.code, -32603)
  })

  await check(`${label}: an unknown revision is answered with the revisions served`, async () => {
    const response = await modernPost(url, 'server/discover', '2099-01-01')
    assert.equal(response.status, 400)
    const body = await response.json()
    assert.equal(body.error?.code, -32022)
    assert(body.error?.data?.supported?.includes(MODERN))
  })

  await check(`${label}: an unauthenticated probe is pointed at OAuth discovery`, async () => {
    const response = await modernPost(url, 'server/discover', MODERN, {
      authorization: 'Bearer invalid',
    })
    assert.equal(response.status, 401)
    assert.match(response.headers.get('www-authenticate') ?? '', /resource_metadata="/)
  })
}

try {
  await checkServer('Sim MCP', new URL('/api/mcp', baseUrl), {
    name: 'search_operations',
    args: { query: 'tables' },
  })
  if (organizationId) {
    await checkServer(
      'Search MCP',
      new URL(`/api/mcp/search/organizations/${organizationId}`, baseUrl)
    )
  }
} catch (error) {
  logger.error('MCP protocol eras E2E failed', { error: getErrorMessage(error) })
  process.exitCode = 1
} finally {
  const report = {
    startedAt,
    completedAt: new Date().toISOString(),
    status: process.exitCode ? 'failed' : 'passed',
    transport: 'Real HTTP against a running app with the MCP SDK clients of both protocol eras',
    connections,
    checks,
  }
  const reportPath = process.env.MCP_ERAS_E2E_REPORT_PATH
  if (reportPath) {
    await mkdir(dirname(reportPath), { recursive: true })
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`)
  }
  logger.info('MCP protocol eras E2E finished', {
    status: report.status,
    passed: checks.filter((item) => item.status === 'passed').length,
    total: checks.length,
  })
}
