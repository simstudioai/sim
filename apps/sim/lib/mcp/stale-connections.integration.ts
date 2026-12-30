/**
 * What happens to an open connection when its MCP server changes, against real PostgreSQL, Redis
 * and HTTP: nothing keeps talking to the old address, whichever process made the change.
 */
import { createServer } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { db } from '@sim/db'
import { mcpServerOauth, mcpServers, user, workspace } from '@sim/db/schema'
import { readTestRedisUrl } from '@sim/db/testing/test-infrastructure'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import Redis from 'ioredis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/** The pool and the persistent connections are off under `isTest`. */
vi.mock('@/lib/core/config/env-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/env-flags')>()),
  isTest: false,
}))
vi.mock('@/lib/mcp/domain-check', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp/domain-check')>()),
  validateMcpServerSsrf: async () => '127.0.0.1',
}))

import { env } from '@/lib/core/config/env'
import { encryptSecret } from '@/lib/core/security/encryption'
import { mcpConnectionManager } from '@/lib/mcp/connection-manager'
import { applyMcpServerMutationEffects } from '@/lib/mcp/orchestration/server-lifecycle'
import { mcpPubSub } from '@/lib/mcp/pubsub'
import { mcpService } from '@/lib/mcp/service'
import type { ToolsChangedEvent } from '@/lib/mcp/types'

const TOOLS_CHANNEL = 'mcp:tools_changed'
const userId = generateId()
const workspaceId = generateId()
const caller = { userId, workspaceSecretsOnly: false }
let serverId: string

function persistentConnections() {
  if (!mcpConnectionManager) throw new Error('Persistent connections are off')
  return mcpConnectionManager
}

/** An MCP server whose `whoami` tool answers with its name, and the tokens it was sent. */
interface FixtureServer {
  url: string
  tokens: Set<string | undefined>
  /** The only token it accepts; undefined accepts anyone. */
  accepts?: string
  close: () => Promise<void>
}

const started: FixtureServer[] = []

async function start(name: string, accepts?: string): Promise<FixtureServer> {
  const http = createServer(async (request, response) => {
    const { authorization } = request.headers
    fixture.tokens.add(authorization)
    if (fixture.accepts && authorization !== `Bearer ${fixture.accepts}`) {
      response.writeHead(401).end()
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405).end()
      return
    }
    const server = new Server(
      { name, version: '1' },
      { capabilities: { tools: { listChanged: true } } }
    )
    server.setRequestHandler(CallToolRequestSchema, async () => ({ content: answerOf(name) }))
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    await server.connect(transport)
    await transport.handleRequest(request, response)
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  if (!address || typeof address === 'string') throw new Error('MCP fixture failed to bind')
  const fixture: FixtureServer = {
    url: `http://127.0.0.1:${address.port}/mcp`,
    tokens: new Set(),
    accepts,
    close: () =>
      new Promise((resolve) => {
        http.close(() => resolve())
        http.closeAllConnections()
      }),
  }
  started.push(fixture)
  return fixture
}

async function whoAnswers(): Promise<unknown> {
  const { content } = await mcpService.executeTool(
    caller,
    serverId,
    { name: 'whoami', arguments: {} },
    workspaceId
  )
  return content
}

const answerOf = (name: string) => [{ type: 'text' as const, text: name }]

async function seedServer(url: string, token: string): Promise<void> {
  await db.insert(mcpServers).values({
    id: serverId,
    workspaceId,
    createdBy: userId,
    name: 'Tools',
    transport: 'streamable-http',
    url,
    authType: 'oauth',
  })
  await db.insert(mcpServerOauth).values(await grant(token))
}

async function grant(token: string) {
  const tokens = JSON.stringify({ access_token: token, token_type: 'Bearer' })
  return {
    id: generateId(),
    mcpServerId: serverId,
    workspaceId,
    tokens: (await encryptSecret(tokens)).encrypted,
  }
}

const otherProcess = new Redis(readTestRedisUrl())

beforeAll(async () => {
  Object.assign(env, { EGRESS_ALLOWED_HOSTS: '127.0.0.1' })
  await db.insert(user).values({
    id: userId,
    name: 'MCP connections',
    email: `${userId}@mcp-connections.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'MCP connections',
    ownerId: userId,
    billedAccountUserId: userId,
  })
  await mcpPubSub.ready()
})

beforeEach(() => {
  serverId = generateId()
})

afterEach(async () => {
  await mcpService.closeServerConnections(serverId, workspaceId)
  await Promise.all(started.splice(0).map((fixture) => fixture.close()))
})

afterAll(async () => {
  otherProcess.disconnect()
  mcpPubSub.dispose()
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, userId))
})

describe('a connection to an MCP server that changed', () => {
  it('is closed when another process changes the server', async () => {
    const { url } = await start('old')
    const now = new Date().toISOString()
    await persistentConnections().connect(
      {
        id: serverId,
        name: 'Tools',
        transport: 'streamable-http',
        url,
        authType: 'none',
        workspaceId,
        createdAt: now,
        updatedAt: now,
      },
      userId,
      workspaceId,
      'settings'
    )
    expect(persistentConnections().hasConnection(serverId)).toBe(true)

    await otherProcess.publish(
      TOOLS_CHANNEL,
      JSON.stringify({
        serverId,
        workspaceId,
        timestamp: Date.now(),
        settingsChanged: true,
      } satisfies ToolsChangedEvent)
    )

    await vi.waitFor(() => expect(persistentConnections().hasConnection(serverId)).toBe(false))
  })

  it('is not reused, nor sent the new token, by a process that never hears of the change', async () => {
    const oldServer = await start('old', 'old-token')
    const newServer = await start('new', 'new-token')
    await seedServer(oldServer.url, 'old-token')
    expect(await whoAnswers()).toEqual(answerOf('old'))

    await db.update(mcpServers).set({ url: newServer.url }).where(eq(mcpServers.id, serverId))
    await db.delete(mcpServerOauth).where(eq(mcpServerOauth.mcpServerId, serverId))
    await db.insert(mcpServerOauth).values(await grant('new-token'))
    oldServer.accepts = 'nothing-now'

    expect(await whoAnswers()).toEqual(answerOf('new'))
    expect([...oldServer.tokens]).toEqual(['Bearer old-token'])
  })

  it.each(['update', 'delete'] as const)(
    'is announced to other processes on %s',
    async (action) => {
      const listener = otherProcess.duplicate()
      try {
        const heard: unknown[] = []
        await listener.subscribe(TOOLS_CHANNEL)
        listener.on('message', (_channel, message) => heard.push(JSON.parse(message)))

        await applyMcpServerMutationEffects({
          action,
          workspaceId,
          result: { success: true, serverId, configurationChanged: true },
        })

        await vi.waitFor(() =>
          expect(heard).toContainEqual(
            expect.objectContaining({ serverId, workspaceId, settingsChanged: true })
          )
        )
      } finally {
        listener.disconnect()
      }
    }
  )
})
