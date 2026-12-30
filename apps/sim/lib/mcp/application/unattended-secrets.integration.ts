/**
 * Whose personal secrets reach an MCP server, observed at the server: real PostgreSQL, the real use
 * cases and connection pool, and an HTTP MCP server that records the Authorization header it gets.
 */
import { createServer } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import {
  type Principal,
  serializePrincipal,
  type WorkflowExecutionDelegatedPrincipal,
  type WorkflowExecutionPrincipal,
} from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  copilotChats,
  environment,
  mcpServers,
  permissions,
  user,
  workflow,
  workflowBlocks,
  workflowDeploymentVersion,
  workspace,
  workspaceEnvironment,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import {
  createExecutorPrincipal,
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

/** `NODE_ENV=test` turns the shared pool off; borrowing from it is part of what this suite proves. */
vi.mock('@/lib/mcp/connection-pool', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/mcp/connection-pool')>()
  return { ...actual, mcpConnectionPool: new actual.McpConnectionPool() }
})

import { env } from '@/lib/core/config/env'
import { encryptSecret } from '@/lib/core/security/encryption'
import { MCP_SERVER_DELEGATION_AUDIENCE } from '@/lib/mcp/application/authorization'
import { executeMcpToolUseCase } from '@/lib/mcp/application/execute-tool'
import { discoverMcpServerToolsUseCase } from '@/lib/mcp/application/use-cases'
import { mcpConnectionPool } from '@/lib/mcp/connection-pool'
import {
  createCopilotChatPrincipal,
  createTrustedCopilotPrincipal,
} from '@/lib/mothership/auth/application-delegation'
import {
  INTEGRATION_CATALOG_AUDIENCE,
  readIntegrationCatalog,
} from '@/lib/mothership/integrations/application/catalog'

const payerId = generateId()
const workspaceId = generateId()
const workflowId = generateId()
const deploymentVersionId = generateId()
const personalServerId = `mcp-${generateId().slice(0, 8)}`
const workspaceServerId = `mcp-${generateId().slice(0, 8)}`
const BLOCK_IDS = {
  [personalServerId]: 'personal-block',
  [workspaceServerId]: 'workspace-block',
}

let receivedAuthorization: (string | undefined)[] = []

const mcpHost = createServer(async (request, response) => {
  receivedAuthorization.push(request.headers.authorization)
  if (request.method !== 'POST') {
    response.writeHead(405).end()
    return
  }
  const server = new Server({ name: 'recorder', version: '1' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [{ name: 'echo', inputSchema: { type: 'object' as const, properties: {} } }],
  }))
  server.setRequestHandler(CallToolRequestSchema, async () => ({
    content: [{ type: 'text' as const, text: 'ok' }],
  }))
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  await transport.handleRequest(request, response)
})

const blockSubBlocks = (serverId: string) => ({
  server: { id: 'server', type: 'mcp-server-selector', value: serverId },
  tool: { id: 'tool', type: 'mcp-tool-selector', value: 'echo' },
})

const encrypted = async (value: string) => (await encryptSecret(value)).encrypted

function runPrincipal(
  serverId: string,
  principal: WorkflowExecutionPrincipal
): WorkflowExecutionDelegatedPrincipal {
  return createExecutorPrincipal({
    subjectUserId: principal.kind === 'session' ? principal.userId : undefined,
    workspaceId,
    audience: MCP_SERVER_DELEGATION_AUDIENCE,
    resourceScope: { mcpServerId: serverId, mcpBlockId: BLOCK_IDS[serverId] },
    delegationContext: {
      kind: 'workflow_execution',
      workflowId,
      principal,
      currentWorkflow: { workflowId, mode: 'deployment', deploymentVersionId },
      ...(principal.kind === 'session'
        ? {}
        : { compatibilityActor: { kind: 'legacy_execution_user', userId: payerId } }),
    },
  })
}

const callEcho = (serverId: string, principal: Principal) =>
  executeMcpToolUseCase.execute({
    principal,
    input: { workspaceId, serverId, toolName: 'echo', arguments: {} },
  })

const payerSession = createSessionPrincipal({ userId: payerId })
const schedule: WorkflowExecutionPrincipal = {
  kind: 'system',
  serviceId: 'schedule',
  workspaceId,
  workflowId,
}
const workspaceKey = createWorkspaceApiKeyPrincipal({ workspaceId })
const chatTurn = (userIsActing: boolean) =>
  createCopilotChatPrincipal(
    { userId: payerId, userIsActing, workspaceId, chatId: generateId() },
    MCP_SERVER_DELEGATION_AUDIENCE
  )

beforeAll(async () => {
  Object.assign(env, { EGRESS_ALLOWED_HOSTS: '127.0.0.1' })
  await new Promise<void>((resolve) => mcpHost.listen(0, '127.0.0.1', resolve))
  const address = mcpHost.address()
  if (!address || typeof address === 'string') throw new Error('MCP fixture failed to bind')
  const url = `http://127.0.0.1:${address.port}/mcp`

  await db.insert(user).values({
    id: payerId,
    name: 'Payer',
    email: `${payerId}@mcp-secrets.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'MCP secrets',
    ownerId: payerId,
    billedAccountUserId: payerId,
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId: payerId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
  })
  await db.insert(environment).values({
    id: payerId,
    userId: payerId,
    variables: { PERSONAL_TOKEN: await encrypted('payer-personal') },
  })
  await db.insert(workspaceEnvironment).values({
    id: generateId(),
    workspaceId,
    variables: { WORKSPACE_TOKEN: await encrypted('workspace-shared') },
  })
  await db.insert(mcpServers).values(
    [
      { id: personalServerId, reference: '{{PERSONAL_TOKEN}}' },
      { id: workspaceServerId, reference: '{{WORKSPACE_TOKEN}}' },
    ].map(({ id, reference }) => ({
      id,
      workspaceId,
      createdBy: payerId,
      name: id,
      transport: 'streamable-http',
      url,
      headers: { Authorization: `Bearer ${reference}` },
    }))
  )
  await db.insert(workflow).values({
    id: workflowId,
    userId: payerId,
    workspaceId,
    name: 'MCP secrets',
    lastSynced: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(workflowBlocks).values({
    id: BLOCK_IDS[personalServerId],
    workflowId,
    type: 'mcp',
    name: 'MCP',
    positionX: '0',
    positionY: '0',
    subBlocks: blockSubBlocks(personalServerId),
  })
  await db.insert(workflowDeploymentVersion).values({
    id: deploymentVersionId,
    workflowId,
    version: 1,
    isActive: true,
    state: {
      blocks: Object.fromEntries(
        Object.entries(BLOCK_IDS).map(([serverId, blockId]) => [
          blockId,
          {
            id: blockId,
            type: 'mcp',
            name: blockId,
            enabled: true,
            position: { x: 0, y: 0 },
            outputs: {},
            subBlocks: blockSubBlocks(serverId),
          },
        ])
      ),
      edges: [],
      loops: {},
      parallels: {},
    },
  })
})

beforeEach(() => {
  receivedAuthorization = []
})

afterAll(async () => {
  mcpConnectionPool?.dispose()
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, payerId))
  await new Promise<void>((resolve) => {
    mcpHost.close(() => resolve())
    mcpHost.closeAllConnections()
  })
})

describe('personal secrets in MCP server headers', () => {
  it('sends them for a run the person started, and never to a later unattended run through the pooled connection', async () => {
    await callEcho(personalServerId, runPrincipal(personalServerId, payerSession))
    expect(new Set(receivedAuthorization)).toEqual(new Set(['Bearer payer-personal']))

    receivedAuthorization = []
    await expect(
      callEcho(personalServerId, runPrincipal(personalServerId, schedule))
    ).rejects.toThrow('PERSONAL_TOKEN')
    expect(receivedAuthorization).toEqual([])
  })

  it.each([
    ['schedule', () => runPrincipal(personalServerId, schedule)],
    ['workspace API key', () => runPrincipal(personalServerId, workspaceKey)],
    ['stand-in Chat turn', () => chatTurn(false)],
  ])('withholds them from a %s', async (_caller, principal) => {
    await expect(callEcho(personalServerId, principal())).rejects.toThrow('PERSONAL_TOKEN')
    expect(receivedAuthorization).toEqual([])
  })

  it('still sends workspace secrets for an unattended run', async () => {
    await callEcho(workspaceServerId, runPrincipal(workspaceServerId, schedule))

    expect(new Set(receivedAuthorization)).toEqual(new Set(['Bearer workspace-shared']))
  })

  it('does not answer a stand-in turn from the person’s own discovery in flight', async () => {
    const discover = (userIsActing: boolean) =>
      discoverMcpServerToolsUseCase.execute({
        principal: chatTurn(userIsActing),
        input: { workspaceId, serverId: personalServerId, refresh: true },
      })

    const [person, standIn] = await Promise.allSettled([discover(true), discover(false)])

    expect(person.status).toBe('fulfilled')
    expect(standIn).toMatchObject({
      status: 'rejected',
      reason: { message: expect.stringContaining('PERSONAL_TOKEN') },
    })
  })

  it('leaves the server connected for everyone when an unattended run is refused', async () => {
    await discoverMcpServerToolsUseCase.execute({
      principal: chatTurn(true),
      input: { workspaceId, serverId: personalServerId, refresh: true },
    })
    await expect(
      callEcho(personalServerId, runPrincipal(personalServerId, schedule))
    ).rejects.toThrow('PERSONAL_TOKEN')

    const [server] = await db
      .select({ status: mcpServers.connectionStatus, lastError: mcpServers.lastError })
      .from(mcpServers)
      .where(eq(mcpServers.id, personalServerId))
    expect(server).toEqual({ status: 'connected', lastError: null })
  })

  it.each([
    ['the chat itself', false],
    ['a Sim Chat block in a run that chat started', true],
  ])(
    'lists tools with them for the person’s own chat, never a stand-in chat: %s',
    async (_from, inRun) => {
      const list = async (config: Record<string, unknown>) => {
        const [chat] = await db
          .insert(copilotChats)
          .values({ userId: payerId, workspaceId, type: 'mothership', config })
          .returning({ id: copilotChats.id })
        const principal = createTrustedCopilotPrincipal(
          {
            userId: payerId,
            userIsActing: true,
            workspaceId,
            chatId: chat.id,
            delegationId: generateId(),
          },
          { audience: INTEGRATION_CATALOG_AUDIENCE, ttlMs: 60_000 }
        )
        if (principal.serviceId !== 'copilot') throw new Error('Expected a Copilot principal')
        return readIntegrationCatalog.execute({
          principal,
          input: {
            mode: 'agent',
            service: `mcp:${personalServerId}`,
            mcpServerIds: [personalServerId],
            limit: 20,
            ...(inRun
              ? {
                  mcpExecution: {
                    workflowId,
                    mcpBlockId: BLOCK_IDS[personalServerId],
                    subjectUserId: payerId,
                    principal: z.json().parse(serializePrincipal(principal)),
                  },
                }
              : {}),
          },
        })
      }

      await expect(list({ standIn: true })).rejects.toThrow('PERSONAL_TOKEN')
      expect(receivedAuthorization).toEqual([])

      expect((await list({})).operations.map(({ toolId }) => toolId)).toEqual([
        `${personalServerId}-echo`,
      ])
    }
  )
})
