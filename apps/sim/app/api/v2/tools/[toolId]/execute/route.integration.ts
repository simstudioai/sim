/**
 * `mcp_run_operation` and `mcp_list_operations` through the tools API, against real PostgreSQL,
 * Redis and a Streamable HTTP MCP server on loopback. A direct call has no workflow run, so the MCP
 * operation must run as the caller the tools API authorized: the owner of a personal API key, or
 * Copilot calling through its CLI.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Server as McpServer } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { db } from '@sim/db'
import { apiKey, auditLog, mcpServers, permissions, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  /** The MCP server fixture listens on loopback, which outbound requests refuse by default. */
  process.env.EGRESS_ALLOWED_IP_RANGES = '127.0.0.1/32'
})

import { markCopilotRequest } from '@/lib/api/server/routes/copilot-request'
import { hashApiKey } from '@/lib/api-key/crypto'
import { type ContentDeliveryGate, observeContentDelivery } from '@/lib/core/application'
import { runSecretAuthority } from '@/lib/mothership/auth/run-authority'
import { POST } from '@/app/api/v2/tools/[toolId]/execute/route'

const userId = generateId()
const workspaceId = generateId()
const serverId = generateId()
const personalKey = `sk-sim-fixture-${generateId()}`

/** The tool calls the MCP fixture received, in order. */
const mcpCalls: Array<{ name: string; arguments: unknown }> = []

/** A stateless MCP server with one `lookup` operation that echoes its query. */
function mcpFixture(): Server {
  return createServer(async (request, response) => {
    const server = new McpServer(
      { name: 'tools-api-fixture', version: '1.0.0' },
      { capabilities: { tools: {} } }
    )
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: 'lookup',
          description: 'Look up a record',
          inputSchema: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query'],
          },
        },
      ],
    }))
    server.setRequestHandler(CallToolRequestSchema, async (call) => {
      mcpCalls.push({ name: call.params.name, arguments: call.params.arguments })
      return { content: [{ type: 'text', text: `found ${String(call.params.arguments?.query)}` }] }
    })
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    response.on('close', () => {
      void transport.close()
      void server.close()
    })
    await server.connect(transport)
    await transport.handleRequest(request, response)
  })
}

/** Admits every item, as Chat's tool executor installs a gate around every tool call. */
const ADMIT_ALL: ContentDeliveryGate = {
  async admit(sources) {
    return sources.map(() => true)
  },
}

type Caller =
  | { apiKey: string }
  | { copilot: { userId: string; workspaceId: string; chatId: string } }

/**
 * Calls the route as the owner of a personal API key, or as Chat's CLI transport dispatches a
 * Copilot `sim tools execute` request in-process: marked, under Chat's content gate.
 */
async function execute(toolId: string, input: Record<string, unknown>, caller: Caller) {
  const request = new NextRequest(`http://localhost:3000/api/v2/tools/${toolId}/execute`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': '127.0.0.1',
      ...('apiKey' in caller ? { 'x-api-key': caller.apiKey } : {}),
    },
    body: JSON.stringify({ workspaceId, input }),
  })
  const context = { params: Promise.resolve({ toolId }) }
  let response: Response
  if ('copilot' in caller) {
    markCopilotRequest(request, {
      ...caller.copilot,
      secretAuthority: runSecretAuthority({ userId: caller.copilot.userId }),
    })
    response = await observeContentDelivery(ADMIT_ALL, () => POST(request, context))
  } else {
    response = await POST(request, context)
  }
  return { status: response.status, body: await response.json() }
}

let fixture: Server

beforeAll(async () => {
  fixture = mcpFixture()
  await new Promise<void>((resolve) => fixture.listen(0, '127.0.0.1', resolve))
  const { port } = fixture.address() as AddressInfo

  const now = new Date()
  await db.insert(user).values({
    id: userId,
    name: 'Tools API MCP fixture',
    email: `${userId}@tools-api-mcp.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Tools API MCP fixture',
    ownerId: userId,
    billedAccountUserId: userId,
    allowPersonalApiKeys: true,
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'write',
  })
  await db.insert(apiKey).values({
    id: generateId(),
    userId,
    name: 'Tools API MCP fixture',
    key: personalKey,
    keyHash: hashApiKey(personalKey),
    type: 'personal',
  })
  await db.insert(mcpServers).values({
    id: serverId,
    workspaceId,
    createdBy: userId,
    name: 'Records',
    transport: 'streamable-http',
    url: `http://127.0.0.1:${port}/mcp`,
    connectionStatus: 'connected',
    statusConfig: { consecutiveFailures: 0 },
  })
})

afterEach(() => {
  mcpCalls.length = 0
})

afterAll(async () => {
  try {
    await new Promise((resolve) => fixture.close(resolve))
    await db.delete(auditLog).where(eq(auditLog.workspaceId, workspaceId))
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, userId))
  } finally {
    await db.$client.end()
  }
})

describe('MCP operations through POST /api/v2/tools/{toolId}/execute', () => {
  it('runs an MCP operation as the owner of a personal API key', async () => {
    const { status, body } = await execute(
      'mcp_run_operation',
      { server: serverId, tool: 'lookup', arguments: { query: 'sim' } },
      { apiKey: personalKey }
    )

    expect(status).toBe(200)
    expect(body.data.error).toBeNull()
    expect(body.data.status).toBe('succeeded')
    expect(body.data.output.content).toEqual([{ type: 'text', text: 'found sim' }])
    expect(mcpCalls).toEqual([{ name: 'lookup', arguments: { query: 'sim' } }])
  })

  it('lists the operations of an MCP server for the owner of a personal API key', async () => {
    const { status, body } = await execute(
      'mcp_list_operations',
      { server: serverId },
      { apiKey: personalKey }
    )

    expect(status).toBe(200)
    expect(body.data.error).toBeNull()
    expect(body.data.status).toBe('succeeded')
    expect(
      body.data.output.operations.map((operation: { name: string }) => operation.name)
    ).toEqual(['lookup'])
    expect(mcpCalls).toEqual([])
  })

  /**
   * A Mothership block inside a workflow run reaches the tools API through the same CLI transport
   * as Chat, without its run or block. A Copilot principal is not held to the block's saved MCP
   * servers, so the tools API must not run an MCP operation as Copilot.
   */
  it('refuses an MCP operation for Copilot calling the tools API through its CLI', async () => {
    const { status, body } = await execute(
      'mcp_run_operation',
      { server: serverId, tool: 'lookup', arguments: { query: 'copilot' } },
      { copilot: { userId, workspaceId, chatId: generateId() } }
    )

    expect(status).toBe(200)
    expect(body.data.status).toBe('failed')
    expect(body.data.output.status).toBe(403)
    expect(body.data.error.message).toBe(
      'MCP operations through the tools API run only with a personal API key or sign-in'
    )
    expect(mcpCalls).toEqual([])
  })
})
