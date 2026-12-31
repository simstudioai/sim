import { authInternalMock, authInternalMockFns } from '@sim/testing/mocks/auth-internal.mock'
import { idMock, idMockFns } from '@sim/testing/mocks/id.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import {
  workspaceFileSecretProvenanceMock,
  workspaceFileSecretProvenanceMockFns,
} from '@sim/testing/mocks/workspace-file-secret-provenance.mock'
import '@sim/testing/mocks/executor'

import { resetEnvMock, setEnv } from '@sim/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveMothershipConversation } from '@/lib/mothership/conversation-id'
import { BlockType } from '@/executor/constants'
import { MothershipBlockHandler } from '@/executor/handlers/mothership/handler'
import type { ExecutionContext, StreamingExecution } from '@/executor/types'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { createAgentStreamPump } from '@/providers/stream-pump'
import type { SerializedBlock } from '@/serializer/types'

authInternalMockFns.mockGenerateInternalDelegationToken.mockResolvedValue('signed-mcp-scope')

const mockAreModelSafeWorkspaceFileKeys =
  workspaceFileSecretProvenanceMockFns.mockAreModelSafeWorkspaceFileKeys
const mockIsOpaqueWorkspaceFileEgressSafe =
  workspaceFileSecretProvenanceMockFns.mockIsOpaqueWorkspaceFileEgressSafe
const mockGenerateId = idMockFns.mockGenerateId

const BILLING_ATTRIBUTION = {
  actorUserId: 'user-1',
  workspaceId: 'workspace-1',
  organizationId: 'organization-1',
  billedAccountUserId: 'owner-1',
  billingEntity: { type: 'organization', id: 'organization-1' },
  billingPeriod: {
    start: '2026-07-01T00:00:00.000Z',
    end: '2026-08-01T00:00:00.000Z',
  },
  payerSubscription: null,
} as const

const PRIVATE_PROVENANCE_TYPE = 'resolved-secret-provenance-v1'
const PRIVATE_PROVENANCE_FIELD = '__resolvedSecretTraceProvenance'
const PRIVATE_PROVENANCE = {
  version: 1,
  complete: true,
  entries: [{ name: 'API_KEY', encryptedValue: 'encrypted-secret' }],
}

const {
  mockBuildAuthHeaders,
  mockBuildAPIUrl,
  mockDiscoverMcpToolsForOperation,
  mockExtractAPIErrorMessage,
  mockReadUserFileContentWithContributors,
} = vi.hoisted(() => ({
  mockBuildAuthHeaders: vi.fn(),
  mockBuildAPIUrl: vi.fn(),
  mockDiscoverMcpToolsForOperation: vi.fn(),
  mockExtractAPIErrorMessage: vi.fn(),
  mockReadUserFileContentWithContributors: vi.fn(),
}))

vi.mock('@/lib/auth/internal', () => authInternalMock)

vi.mock(
  '@/lib/uploads/contexts/workspace/file-secret-provenance',
  () => workspaceFileSecretProvenanceMock
)

vi.mock('@/lib/internal/mcp/discover-tools', () => ({
  discoverMcpToolsForOperation: mockDiscoverMcpToolsForOperation,
}))

vi.mock('@/executor/utils/http', () => ({
  buildAuthHeaders: mockBuildAuthHeaders,
  buildAPIUrl: mockBuildAPIUrl,
  extractAPIErrorMessage: mockExtractAPIErrorMessage,
}))

vi.mock('@sim/utils/id', () => idMock)

vi.mock('@/lib/execution/payloads/materialization.server', () => ({
  readUserFileContentWithContributors: mockReadUserFileContentWithContributors,
}))

const mockMothershipLogger = getMockLogger('MothershipBlockHandler')

function createAbortError(): Error {
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  return error
}

function createAbortableFetchPromise(signal?: AbortSignal): Promise<Response> {
  return new Promise((_resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError())
      return
    }

    signal?.addEventListener(
      'abort',
      () => {
        reject(createAbortError())
      },
      { once: true }
    )
  })
}

async function readStreamText(stream: ReadableStream): Promise<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    text += decoder.decode(value, { stream: true })
  }

  text += decoder.decode()
  reader.releaseLock()
  return text
}

function createTraceRegistryMock(): ResolvedSecretTraceRegistry & {
  importProvenanceForValue: ReturnType<typeof vi.fn>
  markIncomplete: ReturnType<typeof vi.fn>
} {
  const importedProvenance = vi.fn().mockResolvedValue(true)
  const originalMarkIncomplete: Array<() => void> = []
  const markIncomplete = vi.fn(() => {
    for (const mark of originalMarkIncomplete) mark()
  })
  const instrument = (registry: ResolvedSecretTraceRegistry): ResolvedSecretTraceRegistry => {
    const forkForInputPaths = registry.forkForInputPaths.bind(registry)
    originalMarkIncomplete.push(registry.markIncomplete.bind(registry))
    registry.importProvenanceForValue = importedProvenance
    registry.markIncomplete = markIncomplete
    registry.forkForInputPaths = ((paths, options) =>
      instrument(forkForInputPaths(paths, options))) as typeof registry.forkForInputPaths
    return registry
  }
  return instrument(new ResolvedSecretTraceRegistry()) as ResolvedSecretTraceRegistry & {
    importProvenanceForValue: ReturnType<typeof vi.fn>
    markIncomplete: ReturnType<typeof vi.fn>
  }
}

describe('MothershipBlockHandler', () => {
  let handler: MothershipBlockHandler
  let block: SerializedBlock
  let context: ExecutionContext
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    handler = new MothershipBlockHandler()
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    mockBuildAuthHeaders.mockResolvedValue({ Authorization: 'Bearer internal' })
    mockBuildAPIUrl.mockReturnValue(new URL('/api/mothership/execute', 'http://localhost:3000'))
    mockExtractAPIErrorMessage.mockResolvedValue('boom')
    mockGenerateId.mockReset()
    mockReadUserFileContentWithContributors.mockReset()
    mockAreModelSafeWorkspaceFileKeys.mockReset()
    mockAreModelSafeWorkspaceFileKeys.mockResolvedValue(true)
    mockIsOpaqueWorkspaceFileEgressSafe.mockReset()
    // The handler refuses to run without the mothership credential.
    setEnv({ COPILOT_API_KEY: 'test-copilot-key' })

    block = {
      id: 'mothership-block-1',
      metadata: { id: BlockType.MOTHERSHIP, name: 'Mothership' },
      position: { x: 0, y: 0 },
      config: { tool: BlockType.MOTHERSHIP, params: {} },
      inputs: { prompt: 'string', conversationId: 'string', files: 'file[]' },
      outputs: {},
      enabled: true,
    } as SerializedBlock

    context = {
      workflowId: 'workflow-1',
      executorDelegationOrigin: {
        workflowId: 'workflow-1',
        subjectUserId: 'user-1',
        executionId: 'execution-1',
      },
      executionId: 'execution-1',
      workspaceId: 'workspace-1',
      userId: 'user-1',
      blockStates: new Map(),
      blockLogs: [],
      metadata: { duration: 0, billingAttribution: BILLING_ATTRIBUTION },
      environmentVariables: {},
      decisions: { router: new Map(), condition: new Map() },
      loopExecutions: new Map(),
      completedLoops: new Set(),
      executedBlocks: new Set(),
      activeExecutionPath: new Set(),
      resolvedSecretTraceRegistry: createTraceRegistryMock(),
    } as ExecutionContext
  })

  afterEach(() => {
    vi.useRealTimers()
    resetEnvMock()
  })

  function createJsonResponse(payload: Record<string, unknown>, status = 200): Response {
    return new Response(
      JSON.stringify({
        ...payload,
        [PRIVATE_PROVENANCE_FIELD]: PRIVATE_PROVENANCE,
      }),
      {
        status,
        headers: {
          'Content-Type': 'application/json',
          'x-sim-private-tool-metadata': PRIVATE_PROVENANCE_TYPE,
        },
      }
    )
  }

  function createNdjsonResponse(events: unknown[], headers: Record<string, string> = {}): Response {
    const encoder = new TextEncoder()
    const enrichedEvents = events.map((event) => {
      if (!event || typeof event !== 'object' || Array.isArray(event)) return event
      const record = event as Record<string, unknown>
      if (record.type === 'error') {
        return { ...record, [PRIVATE_PROVENANCE_FIELD]: PRIVATE_PROVENANCE }
      }
      if (record.type === 'final' && record.data && typeof record.data === 'object') {
        return {
          ...record,
          data: {
            ...(record.data as Record<string, unknown>),
            [PRIVATE_PROVENANCE_FIELD]: PRIVATE_PROVENANCE,
          },
        }
      }
      return event
    })
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const event of enrichedEvents) {
            controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
          }
          controller.close()
        },
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'x-sim-private-tool-metadata': PRIVATE_PROVENANCE_TYPE,
          ...headers,
        },
      }
    )
  }

  it('imports marker-gated JSON provenance without exposing it in block output', async () => {
    const registry = createTraceRegistryMock()
    context.resolvedSecretTraceRegistry = registry
    mockGenerateId
      .mockReturnValueOnce('chat-uuid')
      .mockReturnValueOnce('message-uuid')
      .mockReturnValueOnce('request-uuid')
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          content: 'raw secret remains functional',
          toolCalls: [],
          __resolvedSecretTraceProvenance: PRIVATE_PROVENANCE,
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'x-sim-private-tool-metadata': PRIVATE_PROVENANCE_TYPE,
          },
        }
      )
    )

    const result = await handler.execute(context, block, { prompt: 'Hello' })

    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(options.headers).toMatchObject({
      'x-sim-request-private-tool-metadata': PRIVATE_PROVENANCE_TYPE,
    })
    expect(registry.importProvenanceForValue).toHaveBeenCalledWith(
      PRIVATE_PROVENANCE,
      expect.objectContaining({
        content: 'raw secret remains functional',
        __resolvedSecretTraceProvenance: undefined,
      }),
      { trusted: true, origin: 'mothership.payloadCrossing' }
    )
    expect(registry.markIncomplete).not.toHaveBeenCalled()
    expect(result).toMatchObject({ content: 'raw secret remains functional' })
    expect(JSON.stringify(result)).not.toContain('__resolvedSecretTraceProvenance')
    expect(JSON.stringify(result)).not.toContain('encrypted-secret')
  })

  it('projects only secrets resolved at the Mothership prompt input path', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'PROMPT_SECRET', plaintext: 'prompt-secret', encryptedValue: 'prompt-ciphertext' },
      { name: 'UNUSED', plaintext: 'x', encryptedValue: 'unused-ciphertext' },
    ])
    registry.recordResolvedAtInputPath('PROMPT_SECRET', 'prompt-secret', ['prompt'])
    registry.recordResolvedInputProjection(
      ['prompt'],
      'Use prompt-secret while Box stays unchanged',
      'Use {{PROMPT_SECRET}} while Box stays unchanged'
    )
    registry.recordResolved('UNUSED', 'x')
    context.resolvedSecretTraceRegistry = registry
    mockGenerateId
      .mockReturnValueOnce('chat-uuid')
      .mockReturnValueOnce('message-uuid')
      .mockReturnValueOnce('request-uuid')
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ content: 'done', toolCalls: [] }), {
        headers: { 'Content-Type': 'application/json' },
      })
    )

    await handler.execute(context, block, {
      prompt: 'Use prompt-secret while Box stays unchanged',
    })

    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit]
    const body = String(options.body)
    expect(body).not.toContain('prompt-secret')
    expect(JSON.parse(body)).toMatchObject({
      messages: [{ content: 'Use {{PROMPT_SECRET}} while Box stays unchanged' }],
    })
  })

  it('preserves a headerless legacy JSON response without poisoning later calls', async () => {
    const registry = createTraceRegistryMock()
    context.resolvedSecretTraceRegistry = registry
    mockGenerateId
      .mockReturnValueOnce('chat-uuid')
      .mockReturnValueOnce('message-uuid')
      .mockReturnValueOnce('request-uuid')
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          content: 'unchanged output',
          toolCalls: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )

    await expect(handler.execute(context, block, { prompt: 'Hello' })).resolves.toMatchObject({
      content: 'unchanged output',
    })

    expect(registry.importProvenanceForValue).not.toHaveBeenCalled()
    expect(registry.markIncomplete).not.toHaveBeenCalled()
  })

  it('rejects a headerless response that contains a partial private envelope', async () => {
    const registry = createTraceRegistryMock()
    context.resolvedSecretTraceRegistry = registry
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          content: 'unchanged output',
          toolCalls: [],
          __resolvedSecretTraceProvenance: PRIVATE_PROVENANCE,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )

    await expect(handler.execute(context, block, { prompt: 'Hello' })).rejects.toThrow(
      'provenance metadata is invalid'
    )

    expect(registry.importProvenanceForValue).not.toHaveBeenCalled()
    expect(registry.markIncomplete).toHaveBeenCalled()
  })

  it('keeps declared JSON error provenance separate from normal result provenance', async () => {
    const registry = createTraceRegistryMock()
    context.resolvedSecretTraceRegistry = registry
    mockExtractAPIErrorMessage.mockResolvedValueOnce('secret-backed failure')
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: 'secret-backed failure',
          __resolvedSecretTraceProvenance: PRIVATE_PROVENANCE,
        }),
        {
          status: 502,
          headers: {
            'Content-Type': 'application/json',
            'x-sim-private-tool-metadata': PRIVATE_PROVENANCE_TYPE,
          },
        }
      )
    )

    await expect(handler.execute(context, block, { prompt: 'Hello' })).rejects.toThrow(
      'Sim execution failed: secret-backed failure'
    )

    expect(registry.importProvenanceForValue).toHaveBeenCalledWith(
      PRIVATE_PROVENANCE,
      expect.objectContaining({
        error: 'secret-backed failure',
        __resolvedSecretTraceProvenance: undefined,
      }),
      { trusted: true, origin: 'mothership.payloadCrossing' }
    )
    expect(context.errorResolvedSecretTraceRegistry).toBeDefined()
    expect(context.errorResolvedSecretTraceRegistry).not.toBe(context.resolvedSecretTraceRegistry)
    expect(context.resolvedSecretTraceRegistry?.getActiveMatches()).toEqual([])
  })

  it('imports final provenance for selected-output streaming without adding it to output', async () => {
    const registry = createTraceRegistryMock()
    context.resolvedSecretTraceRegistry = registry
    context.stream = true
    context.selectedOutputs = [`${block.id}_content`]
    mockGenerateId
      .mockReturnValueOnce('chat-uuid')
      .mockReturnValueOnce('message-uuid')
      .mockReturnValueOnce('request-uuid')
    fetchMock.mockResolvedValue(
      createNdjsonResponse(
        [
          { type: 'chunk', content: 'unchanged' },
          {
            type: 'final',
            data: {
              content: 'unchanged',
              toolCalls: [],
              __resolvedSecretTraceProvenance: PRIVATE_PROVENANCE,
            },
          },
        ],
        { 'x-sim-private-tool-metadata': PRIVATE_PROVENANCE_TYPE }
      )
    )

    const result = (await handler.execute(context, block, {
      prompt: 'Hello',
    })) as StreamingExecution

    await expect(readStreamText(result.stream)).resolves.toBe('unchanged')
    expect(registry.importProvenanceForValue).toHaveBeenCalledWith(
      PRIVATE_PROVENANCE,
      expect.objectContaining({
        content: 'unchanged',
        __resolvedSecretTraceProvenance: undefined,
      }),
      { trusted: true, origin: 'mothership.payloadCrossing' }
    )
    expect(registry.markIncomplete).not.toHaveBeenCalled()
    expect(JSON.stringify(result.execution.output)).not.toContain('__resolvedSecretTraceProvenance')
    expect(JSON.stringify(result.execution.output)).not.toContain('encrypted-secret')
  })

  it.each([
    { stamped: 'held their grants', capabilityGovernedHoldsGrants: true, acting: true },
    { stamped: 'did not hold their grants', capabilityGovernedHoldsGrants: false, acting: false },
  ])(
    "signs a table cell run's subject as acting only when the write that stamped it $stamped",
    async ({ capabilityGovernedHoldsGrants, acting }) => {
      context.principal = {
        kind: 'system',
        serviceId: 'table',
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
      }
      context.metadata = {
        ...context.metadata,
        capabilityGovernedUserId: 'user-1',
        capabilityGovernedHoldsGrants,
      }
      /** A parent Sim Chat turn's signed claim, which this block must decide afresh. */
      const parentClaim = { actingUserId: 'parent-user' }
      context.executorDelegationOrigin = {
        workflowId: 'workflow-1',
        subjectUserId: 'user-1',
        executionId: 'execution-1',
        ...parentClaim,
      }
      fetchMock.mockResolvedValue(createJsonResponse({ content: 'done', toolCalls: [] }))

      await handler.execute(context, block, { prompt: 'Hello' })

      const call = authInternalMockFns.mockGenerateInternalDelegationToken.mock.calls.at(-1)
      expect(call?.[0].actingUserId).toBe(acting ? 'user-1' : undefined)
    }
  )

  it('rejects execution before the internal request when billing attribution is missing', async () => {
    context.metadata.billingAttribution = undefined

    await expect(
      handler.execute(context, block, { prompt: 'Hello from workflow' })
    ).rejects.toThrow('Billing attribution is required for Mothership execution')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('keeps a resolved conversation ID out of logs and off the wire', async () => {
    const conversationId = 'chat-plaintext-secret-__var_API_KEY-__sim_secret_API_KEY'
    mockGenerateId.mockReturnValueOnce('message-uuid').mockReturnValueOnce('request-uuid')
    fetchMock.mockResolvedValue(
      createJsonResponse({
        content: 'continued',
        model: 'mothership',
        conversationId,
        tokens: {},
        toolCalls: [],
      })
    )

    await handler.execute(context, block, {
      prompt: 'Continue this thread',
      conversationId,
    })

    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit]
    const body = JSON.parse(String(options.body))
    expect(body.chatId).toBe(resolveMothershipConversation('workspace-1', conversationId).chatId)
    expect(body.chatId).not.toContain('chat-plaintext-secret')

    const logged = JSON.stringify(mockMothershipLogger.info.mock.calls)
    expect(logged).not.toContain('chat-plaintext-secret')
    expect(logged).not.toContain('__var_')
    expect(logged).not.toContain('__sim_')
  })

  it.each(['auto', 'force', 'none'])(
    'resolves variable MCP permission mode %s before discovery and execution',
    async (mode) => {
      fetchMock.mockResolvedValue(createJsonResponse({ content: 'done', toolCalls: [] }))
      block.canonicalModes = { '0:agentToolUsageControl': 'advanced' }
      await handler.execute(context, block, {
        prompt: 'Use my tools',
        tools: [
          {
            type: 'mcp',
            usageControl: 'auto',
            usageControlExpression: ` ${mode.toUpperCase()} `,
            params: { serverId: 'mcp-server-1', toolName: 'search' },
          },
        ],
      })
      const body = JSON.parse(String(fetchMock.mock.calls[0][1].body))
      expect(body.mcpTools).toEqual(
        mode === 'none'
          ? undefined
          : [
              {
                type: 'mcp',
                usageControl: mode,
                params: { serverId: 'mcp-server-1', toolName: 'search' },
              },
            ]
      )
    }
  )

  it.each(['', 'sometimes', '<start.unresolved>', null])(
    'rejects an invalid variable mode before making requests: %s',
    async (mode) => {
      block.canonicalModes = { '0:agentToolUsageControl': 'advanced' }
      mockDiscoverMcpToolsForOperation.mockClear()
      await expect(
        handler.execute(context, block, {
          prompt: 'Use tools',
          tools: [
            {
              type: 'mcp-server-advanced',
              usageControlExpression: mode,
              params: { serverId: 'mcp-server-1' },
            },
          ],
        })
      ).rejects.toThrow('mode must resolve to Auto, Force, or None')
      expect(fetchMock).not.toHaveBeenCalled()
      expect(mockDiscoverMcpToolsForOperation).not.toHaveBeenCalled()
    }
  )

  it('forwards only enabled MCP tools and selected skills', async () => {
    mockGenerateId
      .mockReturnValueOnce('chat-uuid')
      .mockReturnValueOnce('message-uuid')
      .mockReturnValueOnce('request-uuid')
    fetchMock.mockResolvedValue(createJsonResponse({ content: 'done', toolCalls: [] }))

    await handler.execute(context, block, {
      prompt: 'Use my tools',
      tools: [
        {
          type: 'mcp',
          title: 'Search',
          usageControl: 'auto',
          params: {
            serverId: 'mcp-server-1',
            toolName: 'search',
            serverName: 'Docs',
            ignored: 'not-forwarded',
          },
          schema: { type: 'object', properties: { query: { type: 'string' } } },
          ignored: 'not-forwarded',
        },
        {
          type: 'mcp',
          usageControl: 'none',
          params: { serverId: 'mcp-server-1', toolName: 'disabled' },
        },
        { type: 'gmail', operation: 'gmail_send' },
      ],
      skills: [{ skillId: 'skill-1', name: 'sales-playbook' }],
    })

    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit]
    const body = JSON.parse(String(options.body))
    expect(body.mcpTools).toEqual([
      {
        type: 'mcp',
        usageControl: 'auto',
        schema: { type: 'object', properties: { query: { type: 'string' } } },
        params: {
          serverId: 'mcp-server-1',
          toolName: 'search',
          serverName: 'Docs',
        },
      },
    ])
    expect(body.contexts).toEqual([{ kind: 'skill', skillId: 'skill-1', label: 'sales-playbook' }])
  })

  it('does not scan arbitrary Mothership metadata, attachment names, or payloads', async () => {
    const secret = 'boundary-secret'
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'UNUSED_SECRET', plaintext: secret, encryptedValue: 'encrypted-unused-secret' },
    ])
    context.resolvedSecretTraceRegistry = registry
    mockGenerateId
      .mockReturnValueOnce('chat-uuid')
      .mockReturnValueOnce('message-uuid')
      .mockReturnValueOnce('request-uuid')
    const attachmentData = Buffer.from(`file contains ${secret}`, 'utf8').toString('base64')
    mockReadUserFileContentWithContributors.mockResolvedValueOnce({ content: attachmentData })
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ content: 'done', toolCalls: [] }), {
        headers: { 'Content-Type': 'application/json' },
      })
    )

    await handler.execute(context, block, {
      prompt: 'Use the selected context',
      files: [
        {
          name: `report-${secret}.txt`,
          key: 'workspace/workspace-1/report.txt',
          size: 32,
          type: 'text/plain',
        },
      ],
      tools: [
        {
          type: 'mcp',
          title: `Search ${secret}`,
          usageControl: 'force',
          params: {
            serverId: 'mcp-server-1',
            toolName: 'search',
            serverName: `Docs ${secret}`,
            credential: secret,
          },
          schema: {
            type: 'object',
            title: `Query ${secret}`,
            description: `Search using ${secret}`,
            properties: {
              query: { type: 'string', description: `Find ${secret}` },
            },
          },
          credential: secret,
        },
      ],
      skills: [{ skillId: 'skill-1', name: `Playbook ${secret}`, credential: secret }],
    })

    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit]
    const body = JSON.parse(String(options.body))
    expect(body.fileAttachments).toEqual([
      {
        type: 'document',
        source: {
          type: 'base64',
          media_type: 'text/plain',
          data: attachmentData,
        },
        filename: `report-${secret}.txt`,
      },
    ])
    expect(body.mcpTools).toEqual([
      {
        type: 'mcp',
        usageControl: 'force',
        schema: {
          type: 'object',
          title: `Query ${secret}`,
          description: `Search using ${secret}`,
          properties: {
            query: { type: 'string', description: `Find ${secret}` },
          },
        },
        params: {
          serverId: 'mcp-server-1',
          toolName: 'search',
          serverName: `Docs ${secret}`,
        },
      },
    ])
    expect(body.contexts).toEqual([
      { kind: 'skill', skillId: 'skill-1', label: `Playbook ${secret}` },
    ])
  })

  it('projects only resolver-recorded model-visible MCP and skill metadata', async () => {
    const secrets = [
      {
        name: 'MCP_SERVER_LABEL',
        plaintext: 'private server label',
        encryptedValue: 'encrypted-server-label',
        path: ['tools', '0', 'params', 'serverName'],
        raw: 'Docs private server label',
        projected: 'Docs {{MCP_SERVER_LABEL}}',
      },
      {
        name: 'MCP_SCHEMA_DESCRIPTION',
        plaintext: 'private schema text',
        encryptedValue: 'encrypted-schema-description',
        path: ['tools', '0', 'schema', 'description'],
        raw: 'Search private schema text for Box',
        projected: 'Search {{MCP_SCHEMA_DESCRIPTION}} for Box',
      },
      {
        name: 'SKILL_LABEL',
        plaintext: 'private skill label',
        encryptedValue: 'encrypted-skill-label',
        path: ['skills', '0', 'name'],
        raw: 'Playbook private skill label',
        projected: 'Playbook {{SKILL_LABEL}}',
      },
      {
        name: 'DISABLED_SERVER_ID',
        plaintext: 'disabled-server-secret',
        encryptedValue: 'encrypted-disabled-server-id',
        path: ['tools', '1', 'params', 'serverId'],
        raw: 'disabled-server-secret',
        projected: '{{DISABLED_SERVER_ID}}',
      },
    ] as const
    const registry = new ResolvedSecretTraceRegistry([
      ...secrets.map(({ name, plaintext, encryptedValue }) => ({
        name,
        plaintext,
        encryptedValue,
      })),
      { name: 'UNUSED_SECRET', plaintext: 'x', encryptedValue: 'encrypted-unused' },
    ])
    for (const secret of secrets) {
      registry.recordResolvedAtInputPath(secret.name, secret.plaintext, secret.path)
      registry.recordResolvedInputProjection(secret.path, secret.raw, secret.projected)
    }
    context.resolvedSecretTraceRegistry = registry
    mockGenerateId
      .mockReturnValueOnce('chat-uuid')
      .mockReturnValueOnce('message-uuid')
      .mockReturnValueOnce('request-uuid')
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ content: 'done', toolCalls: [] }), {
        headers: { 'Content-Type': 'application/json' },
      })
    )
    const tools = [
      {
        type: 'mcp',
        params: {
          serverId: 'mcp-server-1',
          toolName: 'search',
          serverName: 'Docs private server label',
        },
        schema: {
          type: 'object',
          description: 'Search private schema text for Box',
          properties: { query: { type: 'string' } },
        },
      },
      {
        type: 'mcp',
        usageControl: 'none',
        params: { serverId: 'disabled-server-secret', toolName: 'disabled' },
      },
    ]
    const skills = [{ skillId: 'skill-1', name: 'Playbook private skill label' }]

    await handler.execute(context, block, {
      prompt: 'Use Box without changing it',
      tools,
      skills,
    })

    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit]
    const body = JSON.parse(String(options.body))
    expect(body.mcpTools).toEqual([
      {
        type: 'mcp',
        usageControl: 'auto',
        schema: {
          type: 'object',
          description: 'Search {{MCP_SCHEMA_DESCRIPTION}} for Box',
          properties: { query: { type: 'string' } },
        },
        params: {
          serverId: 'mcp-server-1',
          toolName: 'search',
          serverName: 'Docs {{MCP_SERVER_LABEL}}',
        },
      },
    ])
    expect(body.contexts).toEqual([
      { kind: 'skill', skillId: 'skill-1', label: 'Playbook {{SKILL_LABEL}}' },
    ])
    expect(JSON.stringify(body)).not.toContain('private server label')
    expect(JSON.stringify(body)).not.toContain('private schema text')
    expect(JSON.stringify(body)).not.toContain('private skill label')
    expect(tools[0].params.serverName).toBe('Docs private server label')
    expect(tools[0].schema.description).toBe('Search private schema text for Box')
    expect(skills[0].name).toBe('Playbook private skill label')
  })

  it('fails closed when a selected skill has incomplete resolver provenance', async () => {
    const registry = new ResolvedSecretTraceRegistry()
    registry.recordResolvedAtInputPath('UNKNOWN_SKILL_ID', 'x', ['skills', '0', 'skillId'])
    context.resolvedSecretTraceRegistry = registry

    await expect(
      handler.execute(context, block, {
        prompt: 'Use the selected skill',
        skills: [{ skillId: 'x' }],
      })
    ).rejects.toThrow('Mothership skill selector provenance is incomplete')

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects only an enabled structural identifier with exact resolver provenance', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'MCP_SERVER_ID',
        plaintext: 'resolved-server-id',
        encryptedValue: 'encrypted-server-id',
      },
    ])
    registry.recordResolvedAtInputPath('MCP_SERVER_ID', 'resolved-server-id', [
      'tools',
      '0',
      'params',
      'serverId',
    ])
    registry.recordResolvedInputProjection(
      ['tools', '0', 'params', 'serverId'],
      'resolved-server-id',
      '{{MCP_SERVER_ID}}'
    )
    context.resolvedSecretTraceRegistry = registry

    await expect(
      handler.execute(context, block, {
        prompt: 'Use the selected tool',
        tools: [
          {
            type: 'mcp',
            params: { serverId: 'resolved-server-id', toolName: 'search' },
          },
        ],
      })
    ).rejects.toThrow('Mothership structural model inputs cannot contain secret references')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('projects a resolver-recorded attachment name without changing file materialization', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'FILE_TOKEN', plaintext: 'x', encryptedValue: 'encrypted-file-token' },
    ])
    registry.recordResolvedAtInputPath('FILE_TOKEN', 'x', ['files', '0', 'name'])
    registry.recordResolvedInputProjection(
      ['files', '0', 'name'],
      'report-x.txt',
      'report-{{FILE_TOKEN}}.txt'
    )
    context.resolvedSecretTraceRegistry = registry
    mockGenerateId
      .mockReturnValueOnce('chat-uuid')
      .mockReturnValueOnce('message-uuid')
      .mockReturnValueOnce('request-uuid')
    const attachmentData = Buffer.from('ordinary bytes', 'utf8').toString('base64')
    mockReadUserFileContentWithContributors.mockResolvedValueOnce({ content: attachmentData })
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ content: 'done', toolCalls: [] }), {
        headers: { 'Content-Type': 'application/json' },
      })
    )

    await handler.execute(context, block, {
      prompt: 'Read the attachment',
      files: [
        {
          name: 'report-x.txt',
          key: 'workspace/workspace-1/report.txt',
          size: 32,
          type: 'text/plain',
        },
      ],
    })

    expect(mockReadUserFileContentWithContributors).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'report-x.txt',
        key: 'workspace/workspace-1/report.txt',
      }),
      expect.any(Object)
    )
    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit]
    const body = JSON.parse(String(options.body))
    expect(body.fileAttachments).toEqual([
      {
        type: 'document',
        source: {
          type: 'base64',
          media_type: 'text/plain',
          data: attachmentData,
        },
        filename: 'report-{{FILE_TOKEN}}.txt',
      },
    ])
  })

  it('rejects resolver-derived inline attachment bytes before materialization', async () => {
    const encodedSecret = 'aW1hZ2U='
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'FILE_BYTES',
        plaintext: encodedSecret,
        encryptedValue: 'encrypted-file-bytes',
      },
    ])
    const inputPath = ['files', '0', 'base64'] as const
    registry.recordResolvedAtInputPath('FILE_BYTES', encodedSecret, inputPath)
    registry.recordResolvedInputProjection(inputPath, encodedSecret, '{{FILE_BYTES}}')
    context.resolvedSecretTraceRegistry = registry

    await expect(
      handler.execute(context, block, {
        prompt: 'Read the attachment',
        files: [
          {
            name: 'example.png',
            key: 'workspace/workspace-1/example.png',
            size: 5,
            type: 'image/png',
            base64: encodedSecret,
          },
        ],
      })
    ).rejects.toThrow('Mothership inline file content cannot contain secret references')
    expect(mockReadUserFileContentWithContributors).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a canonical tracked file whose exact byte provenance is not model-safe', async () => {
    mockGenerateId
      .mockReturnValueOnce('chat-uuid')
      .mockReturnValueOnce('message-uuid')
      .mockReturnValueOnce('request-uuid')
    mockAreModelSafeWorkspaceFileKeys.mockResolvedValueOnce(false)

    await expect(
      handler.execute(context, block, {
        prompt: 'Read this file',
        files: [
          {
            name: 'report.txt',
            key: 'workspace/workspace-1/report.txt',
            size: 32,
            type: 'text/plain',
          },
        ],
      })
    ).rejects.toThrow('File cannot be sent to a model because its secret provenance is unavailable')
    expect(mockReadUserFileContentWithContributors).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a document that embeds a file whose provenance is not model-safe', async () => {
    mockGenerateId
      .mockReturnValueOnce('chat-uuid')
      .mockReturnValueOnce('message-uuid')
      .mockReturnValueOnce('request-uuid')
    const embedded = {
      fileId: 'embedded-1',
      key: 'workspace/workspace-1/embedded.png',
      context: 'workspace' as const,
    }
    mockReadUserFileContentWithContributors.mockResolvedValueOnce({
      content: Buffer.from('%PDF-1.7', 'utf8').toString('base64'),
      renderedContributingFiles: [embedded],
    })
    mockIsOpaqueWorkspaceFileEgressSafe.mockResolvedValueOnce(false)

    await expect(
      handler.execute(context, block, {
        prompt: 'Summarize this report',
        files: [
          {
            name: 'report.pdf',
            key: 'workspace/workspace-1/report.pdf',
            size: 32,
            type: 'application/pdf',
          },
        ],
      })
    ).rejects.toThrow('File cannot be sent to a model because its secret provenance is unavailable')
    expect(mockIsOpaqueWorkspaceFileEgressSafe).toHaveBeenCalledWith('workspace-1', embedded)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('consumes mothership execute heartbeat streams until the final result', async () => {
    mockGenerateId.mockReturnValueOnce('chat-uuid')
    mockGenerateId.mockReturnValueOnce('message-uuid')
    mockGenerateId.mockReturnValueOnce('request-uuid')

    fetchMock.mockResolvedValue(
      createNdjsonResponse([
        { type: 'heartbeat', timestamp: '2026-05-15T18:13:48.000Z' },
        {
          type: 'final',
          data: {
            content: 'streamed done',
            model: 'mothership',
            conversationId: 'chat-uuid',
            tokens: { total: 7 },
            toolCalls: [{ name: 'tool_a', params: { a: 1 }, result: 'ok', durationMs: 42 }],
            cost: { total: 0.1 },
          },
        },
      ])
    )

    const result = await handler.execute(context, block, { prompt: 'Hello from workflow' })

    expect(result).toEqual({
      content: 'streamed done',
      model: 'mothership',
      conversationId: 'chat-uuid',
      tokens: { total: 7 },
      toolCalls: {
        list: [
          {
            name: 'tool_a',
            arguments: { a: 1 },
            result: 'ok',
            error: undefined,
            duration: 42,
          },
        ],
        count: 1,
      },
      cost: { total: 0.1 },
    })
  })

  it('preserves failed tool calls as output metadata without throwing', async () => {
    mockGenerateId.mockReturnValueOnce('chat-uuid')
    mockGenerateId.mockReturnValueOnce('message-uuid')
    mockGenerateId.mockReturnValueOnce('request-uuid')

    fetchMock.mockResolvedValue(
      createNdjsonResponse([
        {
          type: 'final',
          data: {
            content: 'The lookup failed, so I could not use that result.',
            model: 'mothership',
            conversationId: 'chat-uuid',
            tokens: { total: 7 },
            toolCalls: [
              {
                name: 'lookup_customer',
                status: 'error',
                params: { email: 'missing@example.com' },
                result: { success: false, error: 'Customer not found' },
                error: 'Customer not found',
                durationMs: 42,
              },
            ],
          },
        },
      ])
    )

    const result = await handler.execute(context, block, { prompt: 'Hello from workflow' })

    expect(result).toEqual({
      content: 'The lookup failed, so I could not use that result.',
      model: 'mothership',
      conversationId: 'chat-uuid',
      tokens: { total: 7 },
      toolCalls: {
        list: [
          expect.objectContaining({
            name: 'lookup_customer',
            status: 'error',
            arguments: { email: 'missing@example.com' },
            result: { success: false, error: 'Customer not found' },
            error: 'Customer not found',
            duration: 42,
          }),
        ],
        count: 1,
      },
      cost: undefined,
    })
  })

  it.each([
    { model: 'gpt-6-astra', effort: 'max', fastMode: true },
    { model: 'claude-opus-5', effort: 'low', fastMode: true },
  ])('forwards model controls and clears hidden Opus Fast mode: $model', async (selection) => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ content: 'done' })))
    await handler.execute(context, block, { prompt: 'hello', ...selection })
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))
    expect(body).toMatchObject({
      effort: selection.effort,
      modelSelection: { model: selection.model, fastMode: selection.model === 'gpt-6-astra' },
    })
  })

  it.each([true, false])('uses deployment agent-event opt-in: %s', async (agentEvents) => {
    context.stream = true
    context.selectedOutputs = [`${block.id}_content`]
    context.metadata.agentEvents = agentEvents
    const timeline = [
      { type: 'thinking_delta', text: 'Considering the request' },
      { type: 'tool_call_start', id: 'tool-1', name: 'Lookup' },
      { type: 'tool_call_end', id: 'tool-1', name: 'Lookup', status: 'success' },
    ]
    fetchMock.mockResolvedValue(
      createNdjsonResponse([
        ...timeline.map((event) => ({ type: 'agent_event', event })),
        { type: 'chunk', content: 'Answer' },
        { type: 'final', data: { content: 'Answer', tokens: { total: 9 } } },
      ])
    )
    const result = (await handler.execute(context, block, {
      prompt: 'hello',
    })) as StreamingExecution
    expect(result.streamFormat).toBe(agentEvents ? 'agent-events-v1' : 'text')
    if (agentEvents) {
      const reader = result.stream.getReader()
      const events = []
      for (;;) {
        const next = await reader.read()
        if (next.done) break
        events.push(next.value)
      }
      expect(events).toEqual([...timeline, { type: 'text_delta', text: 'Answer' }])
    } else {
      await expect(readStreamText(result.stream)).resolves.toBe('Answer')
    }
    expect(result.execution.output).toMatchObject({ content: 'Answer', tokens: { total: 9 } })
  })

  it.each([true, false])(
    'projects only the post-tool final answer: agent events %s',
    async (agentEvents) => {
      context.stream = true
      context.selectedOutputs = [`${block.id}_content`]
      context.metadata.agentEvents = agentEvents
      fetchMock.mockResolvedValue(
        createNdjsonResponse([
          {
            type: 'agent_event',
            v: 1,
            event: { type: 'text_delta', text: 'I will check.', turn: 'pending' },
          },
          { type: 'agent_event', event: { type: 'turn_end', turn: 'intermediate' } },
          { type: 'agent_event', event: { type: 'tool_call_start', id: 'lookup', name: 'Lookup' } },
          {
            type: 'agent_event',
            event: { type: 'tool_call_end', id: 'lookup', name: 'Lookup', status: 'success' },
          },
          {
            type: 'agent_event',
            v: 1,
            event: { type: 'text_delta', text: 'Final answer.', turn: 'pending' },
          },
          { type: 'agent_event', event: { type: 'turn_end', turn: 'final' } },
          { type: 'final', data: { content: 'Final answer.' } },
        ])
      )
      const result = (await handler.execute(context, block, {
        prompt: 'hello',
      })) as StreamingExecution
      const pump = createAgentStreamPump({
        source: result.stream,
        streamFormat: result.streamFormat,
      })
      const text = readStreamText(pump.textStream!)
      await pump.run()
      expect(await text).toBe('Final answer.')
      expect(result.execution.output.content).toBe('Final answer.')
    }
  )

  it('streams mothership assistant chunks and preserves final metadata', async () => {
    context.stream = true
    context.selectedOutputs = [`${block.id}_content`]
    mockGenerateId.mockReturnValueOnce('chat-uuid')
    mockGenerateId.mockReturnValueOnce('message-uuid')
    mockGenerateId.mockReturnValueOnce('request-uuid')

    fetchMock.mockResolvedValue(
      createNdjsonResponse([
        { type: 'heartbeat', timestamp: '2026-05-15T18:13:48.000Z' },
        { type: 'chunk', content: 'Hello' },
        { type: 'heartbeat', timestamp: '2026-05-15T18:14:03.000Z' },
        { type: 'chunk', content: ' world' },
        {
          type: 'final',
          data: {
            content: 'Hello world',
            model: 'mothership',
            conversationId: 'chat-uuid',
            tokens: { total: 7 },
            toolCalls: [{ name: 'tool_a', params: { a: 1 }, result: 'ok', durationMs: 42 }],
            cost: { total: 0.1 },
          },
        },
      ])
    )

    const result = await handler.execute(context, block, { prompt: 'Hello from workflow' })
    expect(result).toHaveProperty('stream')

    const streamingExecution = result as StreamingExecution
    await expect(readStreamText(streamingExecution.stream)).resolves.toBe('Hello world')
    expect(streamingExecution.execution.output).toEqual({
      content: 'Hello world',
      model: 'mothership',
      conversationId: 'chat-uuid',
      tokens: { total: 7 },
      toolCalls: {
        list: [
          {
            name: 'tool_a',
            arguments: { a: 1 },
            result: 'ok',
            error: undefined,
            duration: 42,
          },
        ],
        count: 1,
      },
      cost: { total: 0.1 },
    })
  })

  it('propagates local aborts to the mothership request', async () => {
    const abortController = new AbortController()
    context.abortSignal = abortController.signal

    mockGenerateId.mockReturnValueOnce('chat-uuid')
    mockGenerateId.mockReturnValueOnce('message-uuid')
    mockGenerateId.mockReturnValueOnce('request-uuid')

    fetchMock.mockImplementation((_url: string, options?: RequestInit) =>
      createAbortableFetchPromise(options?.signal as AbortSignal | undefined)
    )

    const executionPromise = handler.execute(context, block, { prompt: 'Abort me' })
    const abortedExecution = executionPromise.catch((error) => error)

    abortController.abort()

    await expect(abortedExecution).resolves.toMatchObject({ name: 'AbortError' })
  })
})
