/**
 * Assistant using a custom source's tools against real Postgres, from finding a tool to its
 * approval, its single run and its receipt. Only the source's own server is replaced.
 */
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { db } from '@sim/db'
import {
  auditLog,
  copilotAsyncToolCalls,
  credential,
  type ManagedMcpToolSnapshot,
  mcpServers,
  organizationMcpSource,
  organizationMcpTool,
  organizationSearchIntegration,
  resourcePolicy,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, sql } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { listOrganizationAssistantActionReceipts } from '@/lib/assistant-actions/application/receipts'
import {
  readOrganizationToolPermissions,
  updateOrganizationToolPermissions,
} from '@/lib/assistant-actions/application/tool-permissions'
import {
  assistantExecutionContext,
  chatId,
  decide,
  delegated as delegate,
  deliver,
  enrollmentId,
  groupId,
  organizationId,
  ownerId,
  prepare,
  principal,
  registerToolPermissionsFixture,
  review,
  runId,
} from '@/lib/assistant-actions/tool-permissions.test-helpers'
import { buildOrganizationAccountAccessPolicy } from '@/lib/credential-groups/application/workspace-access-policy'
import { prepareOrganizationPersonalConnection } from '@/lib/credentials/application/resolve-organization-personal-token'
import { encryptManagedMcpTokens } from '@/lib/credentials/managed-mcp'
import { listAssistantCustomMcpTools } from '@/lib/custom-mcp/assistant-catalog'
import { customMcpSourceKey, customMcpToolKey } from '@/lib/custom-mcp/tool-policy'
import { McpOauthRedirectRequired } from '@/lib/mcp/oauth/provider'
import { mcpService } from '@/lib/mcp/service'
import type { McpTool, McpToolCall, McpToolResult } from '@/lib/mcp/types'
import { TOOL_WATCHDOG_LONG_RUNNING_MS } from '@/lib/mothership/constants'
import {
  INTEGRATION_CATALOG_AUDIENCE,
  readIntegrationCatalog,
} from '@/lib/mothership/integrations/application/catalog'
import { createStreamingContext } from '@/lib/mothership/request/context/request-context'
import { createEvent } from '@/lib/mothership/request/session/event'
import type { StreamEvent } from '@/lib/mothership/request/types'
import { runStreamLoop } from '@/lib/mothership/request/worker/stream'
import { executeTool } from '@/lib/mothership/tool-executor/executor'

vi.hoisted(() => {
  Object.assign(process.env, {
    JIRA_CLIENT_ID: 'assistant-fixture-client',
    JIRA_CLIENT_SECRET: 'assistant-fixture-client-secret',
    GOOGLE_CLIENT_ID: 'assistant-google-fixture-client',
    GOOGLE_CLIENT_SECRET: 'assistant-google-fixture-secret',
    SALESFORCE_CLIENT_ID: 'assistant-salesforce-fixture-client',
    SALESFORCE_CLIENT_SECRET: 'assistant-salesforce-fixture-secret',
  })
})
vi.mock('@/lib/credential-groups/scoped-availability', () => ({
  isScopedCredentialGroupsAvailable: async () => true,
}))

registerToolPermissionsFixture()

const serverId = generateId()
const sourceId = generateId()
const mcpCredentialId = `mcp-cg-${generateId()}`
const sourceKey = customMcpSourceKey(sourceId)
const readId = customMcpToolKey(sourceId, 'find_contract')
const writeId = customMcpToolKey(sourceId, 'update_contract')

const readTool: ManagedMcpToolSnapshot = {
  name: 'find_contract',
  description: 'Finds contracts',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  declaredReadOnly: true,
}
const writeTool: ManagedMcpToolSnapshot = {
  name: 'update_contract',
  description: 'Updates a contract',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
}

/** What the source's server lists and answers; tests change it as a server would. */
const remote: {
  tools: ManagedMcpToolSnapshot[]
  calls: McpToolCall[]
  list: () => Promise<void>
  answer: () => Promise<McpToolResult>
} = { tools: [], calls: [], list: async () => {}, answer: async () => ({ content: [] }) }

function connectRemote() {
  vi.spyOn(mcpService, 'openManagedMcpSession').mockImplementation(async () => ({
    listTools: async () => {
      await remote.list()
      return remote.tools.map(
        ({ declaredReadOnly, ...tool }) =>
          ({
            ...tool,
            serverId,
            serverName: 'Contracts',
            ...(declaredReadOnly === undefined
              ? {}
              : { annotations: { readOnlyHint: declaredReadOnly } }),
          }) as McpTool
      )
    },
    callTool: async (call: McpToolCall) => {
      remote.calls.push(call)
      return remote.answer()
    },
    disconnect: async () => {},
  }))
}

const list = (toolId?: string) =>
  listAssistantCustomMcpTools({ organizationId, userId: ownerId, toolId })
const listed = async () => (await list()).map(({ name }) => name).sort()
/** Lets the next search ask the server again. */
const forgetList = () =>
  db.update(credential).set({ mcpToolsRefreshedAt: null }).where(eq(credential.id, mcpCredentialId))
const setSource = (approved: boolean) =>
  db
    .update(organizationSearchIntegration)
    .set({ approved })
    .where(
      and(
        eq(organizationSearchIntegration.organizationId, organizationId),
        eq(organizationSearchIntegration.connectorType, sourceKey)
      )
    )
const delegated = (audience: string) => ({ ...delegate, audience })
async function setTool(toolId: string, policy: 'allow' | 'ask' | 'block') {
  const input = { organizationId, credentialId: mcpCredentialId }
  const { revision, toolsVersion } = await readOrganizationToolPermissions.execute({
    principal,
    input,
  })
  await updateOrganizationToolPermissions.execute({
    principal,
    input: { ...input, revision, toolsVersion, change: { kind: 'tool', toolId, policy } },
  })
}
async function pending(toolCallId: string) {
  const action = (await review()).actions.find((entry) => entry.toolCallId === toolCallId)
  if (!action) throw new Error('Expected a pending action review')
  return action
}
const row = async (toolCallId: string) =>
  (
    await db
      .select()
      .from(copilotAsyncToolCalls)
      .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
  )[0]
const audits = () =>
  db
    .select({ metadata: auditLog.metadata, toolName: auditLog.resourceName })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.organizationId, organizationId),
        eq(auditLog.action, 'tool.executed'),
        sql`${auditLog.metadata}->>'mcpServerId' = ${serverId}`
      )
    )

beforeAll(async () => {
  await db.insert(mcpServers).values({
    id: serverId,
    organizationId,
    credentialGroupId: groupId,
    managedConnectorId: 'custom',
    name: 'Contracts',
    transport: 'streamable-http',
    url: 'https://contracts.example.test/mcp',
    authType: 'oauth',
  })
  await db.insert(organizationMcpSource).values({
    id: sourceId,
    mcpServerId: serverId,
    organizationId,
    authorizationServer: 'https://sign-in.example.test',
    setupCompletedAt: new Date(),
  })
  await db.insert(resourcePolicy).values({
    id: generateId(),
    organizationId,
    resourceType: 'credential_group',
    resourceId: groupId,
    document: buildOrganizationAccountAccessPolicy(groupId, []),
  })
  await db.insert(organizationSearchIntegration).values({
    organizationId,
    connectorType: sourceKey,
    approved: true,
  })
  await db.insert(organizationMcpTool).values([
    { sourceId, name: 'find_contract', effect: 'read', revision: 1, declaredReadOnly: true },
    { sourceId, name: 'update_contract', effect: 'write', revision: 2 },
  ])
})

beforeEach(async () => {
  remote.tools = [readTool, writeTool]
  remote.calls = []
  remote.list = async () => {}
  remote.answer = async () => ({ content: [{ type: 'text', text: 'Contract 42' }] })
  connectRemote()
  await db.delete(credential).where(eq(credential.id, mcpCredentialId))
  await db.insert(credential).values({
    id: mcpCredentialId,
    organizationId,
    type: 'managed_mcp',
    displayName: 'owner@example.test',
    credentialGroupEnrollmentId: enrollmentId,
    mcpServerId: serverId,
    mcpOauthConfigVersion: 1,
    managedOauthStatus: 'active',
    encryptedOauthTokenSet: await encryptManagedMcpTokens({
      access_token: 'fixture-access',
      token_type: 'Bearer',
    }),
    mcpTools: [readTool, writeTool],
    grantedAt: new Date(),
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('finding tools', () => {
  it('offers only the tools the person may use and their account has', async () => {
    expect(await listed()).toEqual([readId, writeId])
    expect((await list(writeId)).find(({ name }) => name === writeId)).toMatchObject({
      service: sourceKey,
      assistant: { effect: 'write', version: 2 },
      input_schema: writeTool.inputSchema,
    })

    await setTool(writeId, 'block')
    expect(await listed()).toEqual([readId])
    await setTool(writeId, 'ask')

    remote.tools = [writeTool, { ...readTool, name: 'not_added_by_an_admin' }]
    await forgetList()
    expect(await listed()).toEqual([writeId])

    await setSource(false)
    expect(await listed()).toEqual([])
  })

  it('is found by intent and by the source’s name through the catalog', async () => {
    const find = (input: { query?: string; service?: string; toolId?: string }) =>
      readIntegrationCatalog.execute({
        principal: delegated(INTEGRATION_CATALOG_AUDIENCE),
        input: { mode: 'assistant', mcpServerIds: [], limit: 20, ...input },
      })
    expect((await find({ query: 'find a contract' })).operations[0]).toMatchObject({
      toolId: readId,
      inputSchema: readTool.inputSchema,
    })
    await forgetList()
    const open = vi.mocked(mcpService.openManagedMcpSession)
    open.mockClear()
    expect((await find({ service: 'slack' })).operations).toEqual([])
    expect(open).not.toHaveBeenCalled()
    const byName = await find({ service: 'contracts' })
    expect(byName.operations.map(({ toolId }) => toolId).sort()).toEqual([readId, writeId])
    expect((await find({ toolId: writeId })).operations).toHaveLength(1)
  })

  it('describes a changed tool as the server has it now', async () => {
    const inputSchema = { type: 'object', properties: { text: { type: 'string' } } }
    remote.tools = [{ ...readTool, inputSchema }, writeTool]
    expect((await list(readId))[0]?.input_schema).toEqual(inputSchema)
  })

  it.each(['fails', 'does not answer'] as const)(
    'offers the last list when the server %s, and does not wait for it again',
    async (outcome) => {
      let lists = 0
      remote.list = () => {
        lists++
        return outcome === 'fails'
          ? Promise.reject(new Error('Fixture server is down'))
          : new Promise(() => {})
      }
      if (outcome === 'does not answer')
        vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort())
      expect(await listed()).toEqual([readId, writeId])
      const before = lists
      expect(await listed()).toEqual([readId, writeId])
      expect(lists).toBe(before)
    }
  )
})

describe('running a tool', () => {
  it('runs an allowed read once, and keeps an audit entry', async () => {
    const call = await prepare(readId, { query: 'acme' })
    await setTool(readId, 'allow')
    const result = await deliver(call)
    expect(result, JSON.stringify(result)).toMatchObject({ status: 'success' })
    expect(JSON.stringify(result.data)).toContain('Contract 42')
    await deliver(call)
    expect(remote.calls).toEqual([{ name: 'find_contract', arguments: { query: 'acme' } }])
    await vi.waitFor(async () => {
      expect(await audits()).toEqual([
        {
          toolName: 'find_contract',
          metadata: expect.objectContaining({ status: 'succeeded', effect: 'read' }),
        },
      ])
    })
  })

  it('drops text that repeats the structured answer and keeps text that adds to it', async () => {
    const draft = 'Created as a draft'
    remote.answer = async () => ({
      structuredContent: { id: '42' },
      content: [
        { type: 'text', text: '{ "id": "42" }' },
        { type: 'text', text: draft },
      ],
    })
    await setTool(readId, 'allow')
    const result = await deliver(await prepare(readId, { query: 'acme' }))
    expect(result.data).toMatchObject({
      structuredContent: { id: '42' },
      content: [{ type: 'text', text: draft }],
    })
  })

  it('names the argument the tool does not accept', async () => {
    await expect(prepare(readId, { query: 7 })).rejects.toThrow(/query/)
  })

  it.each(['allow', 'skip', 'block', 'changed', 'reconnected'] as const)(
    'holds a write for approval and then respects %s',
    async (outcome) => {
      const call = await prepare(writeId, { id: '42' })
      expect(remote.calls).toEqual([])
      const action = await pending(call.toolCallId)
      expect(action).toMatchObject({
        name: 'Update contract',
        effect: 'write',
        account: { displayName: 'owner@example.test', customSource: { name: 'Contracts' } },
        fields: [{ name: 'id', value: '42', editable: false }],
      })
      await expect(
        decide(call.toolCallId, action.proposalVersion, 'allow', { id: '43' })
      ).rejects.toThrow('This action cannot be edited')

      if (outcome === 'skip') await decide(call.toolCallId, action.proposalVersion, 'skip')
      else await decide(call.toolCallId, action.proposalVersion, 'allow')
      if (outcome === 'block') await setTool(writeId, 'block')
      if (outcome === 'changed')
        remote.tools = [readTool, { ...writeTool, description: 'Deletes a contract' }]
      if (outcome === 'reconnected')
        await db
          .update(credential)
          .set({ grantedAt: new Date(Date.now() + 1000) })
          .where(eq(credential.id, mcpCredentialId))

      const result = await deliver(call)
      expect(result.status, JSON.stringify(result)).toBe(
        outcome === 'allow' ? 'success' : outcome === 'skip' ? 'cancelled' : 'error'
      )
      await deliver(call)
      expect(remote.calls).toEqual(
        outcome === 'allow' ? [{ name: 'update_contract', arguments: { id: '42' } }] : []
      )
      if (outcome === 'changed') {
        const again = await prepare(writeId, { id: '42' })
        await decide(again.toolCallId, (await pending(again.toolCallId)).proposalVersion, 'allow')
        expect(await deliver(again)).toMatchObject({ status: 'success' })
      }
      const { receipts } = await listOrganizationAssistantActionReceipts.execute({
        principal,
        input: { organizationId, chatId, toolCallIds: [call.toolCallId] },
      })
      expect(receipts).toEqual([
        expect.objectContaining({
          name: 'Update contract',
          state: outcome === 'allow' ? 'succeeded' : outcome === 'skip' ? 'cancelled' : 'failed',
          detailsAvailable: true,
        }),
      ])
    }
  )

  it.each([
    ['is lost', new Error('Fixture connection closed'), undefined],
    [
      'breaks the declared output',
      new McpError(ErrorCode.InvalidParams, 'Structured content does not match'),
      { type: 'object' as const },
    ],
  ])('says a write may have happened when its answer %s', async (_case, error, outputSchema) => {
    remote.tools = [readTool, { ...writeTool, ...(outputSchema ? { outputSchema } : {}) }]
    await list()
    remote.answer = async () => {
      throw error
    }
    const call = await prepare(writeId, { id: '42' })
    await decide(call.toolCallId, (await pending(call.toolCallId)).proposalVersion, 'allow')
    expect((await deliver(call)).data).toMatchObject({ outcomeUnknown: true, doNotRetry: true })
  })

  it('asks the person to reconnect when the server turned their sign-in away', async () => {
    const call = await prepare(writeId, { id: '42' })
    await decide(call.toolCallId, (await pending(call.toolCallId)).proposalVersion, 'allow')
    remote.answer = async () => {
      throw new McpOauthRedirectRequired('https://login.example.com/authorize')
    }
    const result = await deliver(call)
    expect(result.message).toContain('Reconnect your account')
    expect(result.data ?? {}).not.toHaveProperty('outcomeUnknown')
  })

  it('says a write may have happened when it runs out of time', async () => {
    const call = await prepare(writeId, { id: '42' })
    await decide(call.toolCallId, (await pending(call.toolCallId)).proposalVersion, 'allow')
    remote.answer = () => new Promise(() => {})
    const later = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      run: () => void,
      ms?: number,
      ...rest: []
    ) =>
      later(run, ms === TOOL_WATCHDOG_LONG_RUNNING_MS ? 1500 : ms, ...rest)) as typeof setTimeout)
    const result = await deliver(call)
    expect(remote.calls).toHaveLength(1)
    expect(result.data).toMatchObject({ outcomeUnknown: true, doNotRetry: true })
    expect((await row(call.toolCallId))?.result).toMatchObject({ outcomeUnknown: true })
  })

  it('refuses a call that was not admitted, such as one made inside another tool', async () => {
    const result = await executeTool(
      readId,
      { query: 'acme' },
      { ...assistantExecutionContext(), toolCallId: generateId() }
    )
    expect(result.success).toBe(false)
    expect(remote.calls).toEqual([])
  })

  it('answers a call delivered again after its tool was blocked, without running it twice', async () => {
    await setTool(readId, 'allow')
    const toolCallId = generateId()
    const workerUrl = 'https://assistant-stream.example.test/stream'
    const frame = { streamId: generateId(), chatId, requestId: generateId() }
    const events = [
      createEvent({
        ...frame,
        seq: 1,
        cursor: '1',
        type: 'tool',
        payload: {
          toolCallId,
          toolName: readId,
          arguments: { query: 'acme' },
          executor: 'sim',
          mode: 'async',
          phase: 'call',
        },
      }),
      createEvent({
        ...frame,
        seq: 2,
        cursor: '2',
        type: 'complete',
        payload: { status: 'complete', textLength: 0 },
      }),
    ]
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
          headers: { 'Content-Type': 'text/event-stream' },
        })
    )
    for (const policy of ['allow', 'block'] as const) {
      await setTool(readId, policy)
      const context = createStreamingContext({ runId, chatId, requestId: frame.requestId })
      const forwarded: StreamEvent[] = []
      await runStreamLoop(workerUrl, {}, context, assistantExecutionContext(), {
        flushAfterEvent: false,
        onEvent: (event) => {
          forwarded.push(event)
        },
      })
      await Promise.all(context.pendingToolPromises.values())
      expect(
        forwarded.flatMap(({ payload }) =>
          'phase' in payload && payload.phase === 'result' ? [payload] : []
        )
      ).toEqual([expect.objectContaining({ status: 'success' })])
    }
    expect(remote.calls).toHaveLength(1)
    expect(await row(toolCallId)).toMatchObject({
      assistantAction: { effect: 'read', credentialId: mcpCredentialId },
    })
  })
})

describe('connecting from chat', () => {
  const connection = (providerName: string) =>
    prepareOrganizationPersonalConnection.execute({
      principal: delegated('sim:knowledge'),
      input: { organizationId, providerName },
    })

  it('finds the source by name or key, and only while it is on', async () => {
    const target = {
      type: 'link',
      provider: sourceKey,
      connectorType: sourceKey,
      connectionMode: 'live',
    }
    expect((await connection(sourceKey)).target).toEqual({
      ...target,
      credentialId: mcpCredentialId,
    })
    await db.delete(credential).where(eq(credential.id, mcpCredentialId))
    const rename = (name: string) =>
      db.update(mcpServers).set({ name }).where(eq(mcpServers.id, serverId))
    await rename('Notion')
    expect(await connection('notion')).toMatchObject({ provider: 'Notion', target })
    await rename('Contracts')
    expect(await connection('contracts')).toMatchObject({ provider: 'Contracts', target })
    await setSource(false)
    await expect(connection('contracts')).rejects.toThrow('unavailable in Assistant')
  })
})
