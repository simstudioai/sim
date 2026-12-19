import {
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { authInternalMock, authInternalMockFns } from '@sim/testing/mocks/auth-internal.mock'
import {
  billingAttributionMock,
  billingAttributionMockFns,
} from '@sim/testing/mocks/billing-attribution.mock'
import { encryptionMock, encryptionMockFns } from '@sim/testing/mocks/encryption.mock'
import { environmentUtilsMockFns } from '@sim/testing/mocks/environment-utils.mock'
import {
  executorPrincipalMock,
  executorPrincipalMockFns,
} from '@sim/testing/mocks/executor-principal.mock'
import { hybridAuthMockFns } from '@sim/testing/mocks/hybrid-auth.mock'
import {
  mothershipChatPayloadMock,
  mothershipChatPayloadMockFns,
} from '@sim/testing/mocks/mothership-chat-payload.mock'
import {
  mothershipHeadlessLifecycleMock,
  mothershipHeadlessLifecycleMockFns,
} from '@sim/testing/mocks/mothership-headless-lifecycle.mock'
import { permissionsMock, permissionsMockFns } from '@sim/testing/mocks/permissions.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  mockComputeWorkspaceEntitlements,
  mockProcessContextsServer,
  mockRequestExplicitStreamAbort,
} = vi.hoisted(() => ({
  mockComputeWorkspaceEntitlements: vi.fn(),
  mockProcessContextsServer: vi.fn(),
  mockRequestExplicitStreamAbort: vi.fn(),
}))

vi.mock('@/lib/auth/internal', () => authInternalMock)
vi.mock('@/lib/internal/principals/executor', () => executorPrincipalMock)

vi.mock('@/lib/core/security/encryption', () => encryptionMock)

vi.mock('@/lib/billing/core/attribution', () => billingAttributionMock)

vi.mock('@/lib/mothership/chat/payload', () => mothershipChatPayloadMock)

vi.mock('@/lib/mothership/chat/process-contents', () => ({
  processContextsServer: mockProcessContextsServer,
}))

vi.mock('@/lib/mothership/entitlements', () => ({
  computeWorkspaceEntitlements: mockComputeWorkspaceEntitlements,
}))

vi.mock('@/lib/mothership/request/lifecycle/headless', () => mothershipHeadlessLifecycleMock)

vi.mock('@/lib/mothership/request/session/explicit-abort', () => ({
  requestExplicitStreamAbort: mockRequestExplicitStreamAbort,
}))

vi.mock('@/lib/mothership/transport/connection', () => ({
  getSimConnection: () => ({ mode: 'checkpoint', channelId: 'f'.repeat(64) }),
}))

vi.mock('@/lib/workspaces/permissions/utils', () => permissionsMock)

import type { CopilotLifecycleOptions } from '@/lib/mothership/request/lifecycle/run'
import { buildExecuteResponsePayload, POST } from '@/app/api/mothership/execute/route'

executorPrincipalMockFns.mockCreateExecutorPrincipalFromExecutionContext.mockResolvedValue({
  workspaceId: 'workspace-1',
})

authInternalMockFns.mockVerifyInternalDelegationToken.mockResolvedValue({
  workflowId: 'workflow-1',
  executionId: 'execution-1',
  mcpBlockId: 'block-1',
  subjectUserId: 'user-1',
})

const mockBuildIntegrationToolSchemas = mothershipChatPayloadMockFns.mockBuildIntegrationToolSchemas
const mockRunHeadlessCopilotLifecycle =
  mothershipHeadlessLifecycleMockFns.mockRunHeadlessCopilotLifecycle

const mockAssertActiveWorkspaceAccess = permissionsMockFns.mockAssertActiveWorkspaceAccess
const mockCheckInternalAuth = hybridAuthMockFns.mockCheckInternalAuth
const mockDecryptSecret = encryptionMockFns.mockDecryptSecret
const mockGetPersonalAndWorkspaceEnv = environmentUtilsMockFns.mockGetPersonalAndWorkspaceEnv
const mockRequireBillingAttributionHeader =
  billingAttributionMockFns.mockRequireBillingAttributionHeader

type Payload = Parameters<typeof buildExecuteResponsePayload>[0]

function resultWithToolCalls(names: string[]): Payload {
  return { content: '', toolCalls: names.map((name) => ({ name })) } as unknown as Payload
}

describe('buildExecuteResponsePayload', () => {
  it('still admits integration and mcp tool calls, and still drops other server tools', () => {
    const payload = buildExecuteResponsePayload(
      resultWithToolCalls(['gmail_send', 'mcp-notion-create', 'read', 'edit_workflow']),
      'chat-1'
    )

    const names = payload.toolCalls.map((tc: { name: string }) => tc.name)
    expect(names).toEqual(['gmail_send', 'mcp-notion-create'])
  })
})

describe('mothership private trace provenance transport', () => {
  const requestBody = {
    workflowId: 'workflow-1',
    executionId: 'execution-1',
    messages: [{ role: 'user', content: 'hello' }],
    workspaceId: 'workspace-1',
    userId: 'user-1',
    chatId: 'chat-1',
    messageId: 'message-1',
    requestId: 'request-1',
  }

  beforeEach(() => {
    mockCheckInternalAuth.mockResolvedValue({
      success: true,
      userId: 'user-1',
      authType: 'internal_jwt',
    })
    mockAssertActiveWorkspaceAccess.mockResolvedValue({ permission: 'write' })
    mockRequireBillingAttributionHeader.mockReturnValue({
      actorUserId: 'user-1',
      workspaceId: 'workspace-1',
    })
    mockGetPersonalAndWorkspaceEnv.mockResolvedValue({
      personalEncrypted: { API_KEY: 'encrypted-secret' },
      workspaceEncrypted: {},
      personalDecrypted: { API_KEY: 'secret-value' },
      workspaceDecrypted: {},
      decryptionFailures: [],
    })
    mockBuildIntegrationToolSchemas.mockResolvedValue([])
    mockComputeWorkspaceEntitlements.mockResolvedValue([])
    mockDecryptSecret.mockResolvedValue({ decrypted: 'secret-value' })
    mockProcessContextsServer.mockResolvedValue([])
    mockRequestExplicitStreamAbort.mockResolvedValue(undefined)
  })

  function successResult() {
    return {
      success: true,
      content: 'secret-value',
      contentBlocks: [],
      toolCalls: [],
      chatId: 'chat-1',
    }
  }

  function activateSecret(options: CopilotLifecycleOptions): void {
    const registry =
      options.environmentContext?.resolvedSecretTraceRegistry ?? options.resolvedSecretTraceRegistry
    registry?.recordResolved('API_KEY', 'secret-value')
  }

  it('builds the model-egress catalog without exposing provenance unless requested', async () => {
    mockRunHeadlessCopilotLifecycle.mockImplementation(
      async (_payload: Record<string, unknown>, options: CopilotLifecycleOptions) => {
        activateSecret(options)
        return successResult()
      }
    )

    const response = await POST(
      createMockRequest(
        'POST',
        requestBody,
        {
          'X-Sim-Mcp-Delegation': 'signed-block',
          Authorization: 'Bearer internal',
          'x-sim-billing-attribution': 'billing',
        },
        'http://localhost:3000/api/mothership/execute'
      ),
      undefined
    )
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(response.headers.get('x-sim-private-tool-metadata')).toBeNull()
    expect(body.content).toBe('secret-value')
    expect(body).not.toHaveProperty('__resolvedSecretTraceProvenance')
    expect(mockGetPersonalAndWorkspaceEnv).toHaveBeenCalledTimes(1)
    expect(mockRunHeadlessCopilotLifecycle).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ environmentContext: expect.any(Object) })
    )
  })

  it('forwards closed model controls and an ordered deduplicated safe timeline', async () => {
    mockRunHeadlessCopilotLifecycle.mockImplementation(
      async (payload: Record<string, unknown>, options: CopilotLifecycleOptions) => {
        expect(payload).toMatchObject({
          modelSelection: { model: 'gpt-6-astra', fastMode: true },
          effort: 'max',
        })
        const base = { v: 1 as const, ts: new Date().toISOString(), stream: { id: 'message-1' } }
        const thinking = {
          ...base,
          seq: 1,
          type: 'text' as const,
          payload: { channel: 'thinking' as const, text: 'Considering' },
        }
        await options.onEvent?.({
          ...base,
          seq: 0,
          type: 'text',
          payload: { channel: 'assistant', text: 'I will check.' },
        })
        await options.onEvent?.(thinking)
        await options.onEvent?.(thinking)
        await options.onEvent?.({
          ...base,
          seq: 2,
          type: 'tool',
          payload: {
            phase: 'call',
            toolCallId: 'tool-1',
            toolName: 'Lookup',
            executor: 'go',
            mode: 'sync',
            partial: true,
            arguments: { secret: 'private-args' },
          },
        })
        await options.onEvent?.({
          ...base,
          seq: 3,
          type: 'tool',
          payload: {
            phase: 'call',
            toolCallId: 'tool-1',
            toolName: 'Lookup',
            executor: 'go',
            mode: 'sync',
          },
        })
        await options.onEvent?.({
          ...base,
          seq: 4,
          type: 'tool',
          payload: {
            phase: 'result',
            toolCallId: 'tool-1',
            toolName: 'Lookup',
            executor: 'go',
            mode: 'sync',
            success: true,
            output: 'private-result',
          },
        })
        await options.onEvent?.({
          ...base,
          seq: 5,
          type: 'text',
          payload: { channel: 'assistant', text: 'Answer' },
        })
        return { ...successResult(), content: 'Answer' }
      }
    )
    const response = await POST(
      createMockRequest(
        'POST',
        {
          ...requestBody,
          modelSelection: { model: 'gpt-6-astra', fastMode: true },
          effort: 'max',
        },
        {
          'X-Sim-Mcp-Delegation': 'signed-block',
          Authorization: 'Bearer internal',
          'x-sim-billing-attribution': 'billing',
          Accept: 'application/x-ndjson',
        },
        'http://localhost:3000/api/mothership/execute'
      ),
      undefined
    )
    const text = await response.text()
    const events = text
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(response.status).toBe(200)
    expect(events.filter((event) => event.type === 'error')).toEqual([])
    expect(events.filter((event) => event.type === 'agent_event')).toEqual(
      [
        { type: 'thinking_delta', text: 'Considering' },
        { type: 'turn_end', turn: 'intermediate' },
        { type: 'tool_call_start', id: 'tool-1', name: 'Lookup' },
        { type: 'tool_call_end', id: 'tool-1', name: 'Lookup', status: 'success' },
        { type: 'turn_end', turn: 'final' },
      ].map((event) => ({ type: 'agent_event', v: 1, event }))
    )
    expect(events.filter((event) => event.type === 'chunk')).toEqual([
      { type: 'chunk', v: 1, content: 'I will check.', turn: 'pending' },
      { type: 'chunk', v: 1, content: 'Answer', turn: 'pending' },
    ])
    expect(text).not.toContain('private-args')
    expect(text).not.toContain('private-result')
  })

  it('keeps headless secret policy server-only', async () => {
    mockRunHeadlessCopilotLifecycle.mockImplementation(
      async (payload: Record<string, unknown>, options: CopilotLifecycleOptions) => {
        expect(payload).not.toHaveProperty('secretScope')
        expect(payload).not.toHaveProperty('mountedSecrets')
        expect(options).toMatchObject({
          secretActorUserId: 'user-1',
          secretMountPolicy: {
            secretScope: 'selected',
            mountedSecrets: ['API_KEY'],
          },
        })
        return successResult()
      }
    )

    const response = await POST(
      createMockRequest(
        'POST',
        {
          ...requestBody,
          secretScope: 'selected',
          mountedSecrets: ['API_KEY'],
        },
        {
          'X-Sim-Mcp-Delegation': 'signed-block',
          Authorization: 'Bearer internal',
          'x-sim-billing-attribution': 'billing',
        },
        'http://localhost:3000/api/mothership/execute'
      ),
      undefined
    )

    expect(response.status).toBe(200)
    // The snapshot builder is gone (revamp): the mount policy stays server-only by riding
    // the LIFECYCLE OPTIONS (sim-side tool execution), never the wire payload.
    const [payload, options] = mockRunHeadlessCopilotLifecycle.mock.calls.at(-1)!
    expect(options.secretMountPolicy).toEqual({
      secretScope: 'selected',
      mountedSecrets: ['API_KEY'],
    })
    expect(payload).not.toHaveProperty('secretMountPolicy')
    expect(payload).not.toHaveProperty('workspaceContext')
  })

  it.each([
    { started: 'by the user', principal: createSessionPrincipal(), userIsActing: true },
    {
      started: 'by a workspace API key, billed to the user',
      principal: createWorkspaceApiKeyPrincipal(),
      userIsActing: false,
    },
    { started: 'with no principal', principal: undefined, userIsActing: false },
  ])(
    "counts the user's access grants only for a block run started $started",
    async ({ principal, userIsActing }) => {
      authInternalMockFns.mockVerifyInternalDelegationToken.mockResolvedValueOnce({
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        mcpBlockId: 'block-1',
        subjectUserId: 'user-1',
        ...(principal ? { principal } : {}),
      })
      mockRunHeadlessCopilotLifecycle.mockResolvedValue(successResult())

      const response = await POST(
        createMockRequest(
          'POST',
          requestBody,
          {
            'X-Sim-Mcp-Delegation': 'signed-block',
            Authorization: 'Bearer internal',
            'x-sim-billing-attribution': 'billing',
          },
          'http://localhost:3000/api/mothership/execute'
        ),
        undefined
      )

      expect(response.status).toBe(200)
      const [, options] = mockRunHeadlessCopilotLifecycle.mock.calls.at(-1)!
      expect(options.userIsActing).toBe(userIsActing)
    }
  )

  it('fails model egress closed when catalog setup fails', async () => {
    mockGetPersonalAndWorkspaceEnv.mockRejectedValueOnce(new Error('catalog unavailable'))
    mockRunHeadlessCopilotLifecycle.mockResolvedValueOnce({
      success: false,
      error: 'Copilot model input could not be safely projected',
      content: '',
      contentBlocks: [],
      toolCalls: [],
      chatId: 'chat-1',
    })

    const response = await POST(
      createMockRequest(
        'POST',
        requestBody,
        {
          'X-Sim-Mcp-Delegation': 'signed-block',
          Authorization: 'Bearer internal',
          'x-sim-billing-attribution': 'billing',
          'x-sim-request-private-tool-metadata': 'resolved-secret-provenance-v1',
        },
        'http://localhost:3000/api/mothership/execute'
      ),
      undefined
    )
    const body = await response.json()

    expect(response.status).toBe(500)
    expect(body.error).toBe('Copilot model input could not be safely projected')
    expect(body.__resolvedSecretTraceProvenance).toEqual({
      version: 1,
      complete: false,
      entries: [],
      scope: { userId: 'user-1', workspaceId: 'workspace-1' },
    })
    expect(mockRunHeadlessCopilotLifecycle).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        environmentContext: undefined,
        resolvedSecretTraceRegistry: expect.any(Object),
      })
    )
  })

  it('fails provenance closed without changing a runtime value that rotated after catalog load', async () => {
    mockRunHeadlessCopilotLifecycle.mockImplementation(
      async (_payload: Record<string, unknown>, options: CopilotLifecycleOptions) => {
        const registry =
          options.environmentContext?.resolvedSecretTraceRegistry ??
          options.resolvedSecretTraceRegistry
        expect(registry?.recordResolved('API_KEY', 'rotated-secret-value')).toBe(false)
        return { ...successResult(), content: 'rotated-secret-value' }
      }
    )

    const response = await POST(
      createMockRequest(
        'POST',
        requestBody,
        {
          'X-Sim-Mcp-Delegation': 'signed-block',
          Authorization: 'Bearer internal',
          'x-sim-billing-attribution': 'billing',
          'x-sim-request-private-tool-metadata': 'resolved-secret-provenance-v1',
        },
        'http://localhost:3000/api/mothership/execute'
      ),
      undefined
    )
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.content).toBe('rotated-secret-value')
    expect(body.__resolvedSecretTraceProvenance).toEqual({
      version: 1,
      complete: false,
      entries: [],
      scope: { userId: 'user-1', workspaceId: 'workspace-1' },
    })
  })

  it('returns exact-empty output provenance on a marker-gated successful request', async () => {
    mockRunHeadlessCopilotLifecycle.mockImplementation(
      async (_payload: Record<string, unknown>, options: CopilotLifecycleOptions) => {
        expect(options.environmentContext).not.toHaveProperty('decryptedEnvVars')
        expect(options.environmentContext?.resolvedSecretTraceRegistry).toBeDefined()
        expect(options.resolvedSecretTraceRegistry).toBeUndefined()
        activateSecret(options)
        return successResult()
      }
    )

    const response = await POST(
      createMockRequest(
        'POST',
        requestBody,
        {
          'X-Sim-Mcp-Delegation': 'signed-block',
          Authorization: 'Bearer internal',
          'x-sim-billing-attribution': 'billing',
          'x-sim-request-private-tool-metadata': 'resolved-secret-provenance-v1',
        },
        'http://localhost:3000/api/mothership/execute'
      ),
      undefined
    )
    const body = await response.json()

    expect(response.headers.get('x-sim-private-tool-metadata')).toBe(
      'resolved-secret-provenance-v1'
    )
    expect(body.content).toBe('secret-value')
    expect(body.__resolvedSecretTraceProvenance).toEqual({
      version: 1,
      complete: true,
      entries: [],
      scope: { userId: 'user-1', workspaceId: 'workspace-1' },
    })
    expect(JSON.stringify(body.__resolvedSecretTraceProvenance)).not.toContain('secret-value')
    expect(mockGetPersonalAndWorkspaceEnv).toHaveBeenCalledTimes(1)
  })

  it('sends enabled MCP IDs without schemas or activating matching configured secrets', async () => {
    mockRunHeadlessCopilotLifecycle.mockImplementation(
      async (payload: Record<string, unknown>, options: CopilotLifecycleOptions) => {
        const registry =
          options.environmentContext?.resolvedSecretTraceRegistry ??
          options.resolvedSecretTraceRegistry
        expect(registry?.exportProvenance()).toEqual({
          version: 1,
          complete: true,
          entries: [],
          scope: { userId: 'user-1', workspaceId: 'workspace-1' },
        })
        expect(payload).not.toHaveProperty('mothershipTools')
        expect(payload).not.toHaveProperty('integrationTools')
        expect(payload.integrationCatalog).toEqual({
          mcpServerIds: ['server-1'],
          mcpToolIds: [],
          mcpExecution: {
            workflowId: 'workflow-1',
            executionId: 'execution-1',
            mcpBlockId: 'block-1',
            subjectUserId: 'user-1',
          },
        })
        expect(JSON.stringify(payload.messages)).toContain('search_integration_tools')
        expect(JSON.stringify(payload.messages)).toContain('call_integration_tool')
        expect(JSON.stringify(payload.messages)).not.toContain('callable directly')
        return successResult()
      }
    )

    const response = await POST(
      createMockRequest(
        'POST',
        {
          ...requestBody,
          contexts: [{ kind: 'mcp', label: 'Docs', serverId: 'server-1' }],
        },
        {
          'X-Sim-Mcp-Delegation': 'signed-block',
          Authorization: 'Bearer internal',
          'x-sim-billing-attribution': 'billing',
          'x-sim-request-private-tool-metadata': 'resolved-secret-provenance-v1',
        },
        'http://localhost:3000/api/mothership/execute'
      ),
      undefined
    )
    const body = await response.json()

    expect(body.error, JSON.stringify(body)).toBeUndefined()
    expect({ status: response.status, provenance: body.__resolvedSecretTraceProvenance }).toEqual({
      status: 200,
      provenance: {
        version: 1,
        complete: true,
        entries: [],
        scope: { userId: 'user-1', workspaceId: 'workspace-1' },
      },
    })
  })

  it('places exact-empty provenance only on the terminal streamed event', async () => {
    mockRunHeadlessCopilotLifecycle.mockImplementation(
      async (_payload: Record<string, unknown>, options: CopilotLifecycleOptions) => {
        activateSecret(options)
        return successResult()
      }
    )

    const response = await POST(
      createMockRequest(
        'POST',
        requestBody,
        {
          'X-Sim-Mcp-Delegation': 'signed-block',
          Authorization: 'Bearer internal',
          'x-sim-billing-attribution': 'billing',
          'x-sim-request-private-tool-metadata': 'resolved-secret-provenance-v1',
          'x-mothership-execute-stream': 'ndjson',
        },
        'http://localhost:3000/api/mothership/execute'
      ),
      undefined
    )
    const events = (await response.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)

    expect(response.headers.get('x-sim-private-tool-metadata')).toBe(
      'resolved-secret-provenance-v1'
    )
    expect(events[0]).toMatchObject({ type: 'heartbeat' })
    expect(events[0]).not.toHaveProperty('__resolvedSecretTraceProvenance')
    expect(events.at(-1)).toMatchObject({
      type: 'final',
      data: {
        content: 'secret-value',
        __resolvedSecretTraceProvenance: {
          entries: [],
        },
      },
    })
  })
})
