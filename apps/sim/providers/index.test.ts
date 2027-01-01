import { BedrockRuntimeServiceException } from '@aws-sdk/client-bedrock-runtime'
import { envFlagsMockFns, resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { apiKeyByokMock, apiKeyByokMockFns } from '@sim/testing/mocks/api-key-byok.mock'
import { toolsMock, toolsMockFns } from '@sim/testing/mocks/tools.mock'
import {
  workspaceFileSecretProvenanceMock,
  workspaceFileSecretProvenanceMockFns,
} from '@sim/testing/mocks/workspace-file-secret-provenance.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockAttachLargeFileRemoteUrls, mockExecuteRequest, mockUploadLargeFilesToProvider } =
  vi.hoisted(() => ({
    mockAttachLargeFileRemoteUrls: vi.fn(),
    mockExecuteRequest: vi.fn(),
    mockUploadLargeFilesToProvider: vi.fn(),
  }))

vi.mock('@/lib/api-key/byok', () => apiKeyByokMock)

vi.mock('@/providers/registry', () => ({
  getProviderExecutor: vi.fn().mockResolvedValue({
    executeRequest: (...args: unknown[]) => mockExecuteRequest(...args),
  }),
}))

vi.mock('@/providers/file-attachments.server', () => ({
  attachLargeFileRemoteUrls: (...args: unknown[]) => mockAttachLargeFileRemoteUrls(...args),
  canUseProviderLargeFilePath: () => true,
  uploadLargeFilesToProvider: (...args: unknown[]) => mockUploadLargeFilesToProvider(...args),
}))

vi.mock(
  '@/lib/uploads/contexts/workspace/file-secret-provenance',
  () => workspaceFileSecretProvenanceMock
)

vi.mock('@/tools', () => toolsMock)

import { classifyFailure } from '@/lib/core/errors/failure-log'
import type { AgentTurnState } from '@/lib/memory/conversation-types'
import { AgentTurnStateMachine } from '@/lib/memory/turn-state'
import type { ExecutionContext, NormalizedBlockOutput, StreamingExecution } from '@/executor/types'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { executeProviderRequest } from '@/providers'
import * as conversationGeneration from '@/providers/conversation-generation'
import { captureProviderConversationStep } from '@/providers/conversation-history'
import {
  isConversationHistoryNotice,
  markConversationHistoryNotice,
} from '@/providers/conversation-metadata'
import { getModelCapabilities, getModelSuccessor, PROVIDER_DEFINITIONS } from '@/providers/models'
import { executeProviderTool } from '@/providers/runtime-context'
import type { AgentStreamEvent } from '@/providers/stream-events'
import {
  ProviderError,
  type ProviderRequest,
  type ProviderResponse,
  type ProviderToolConfig,
} from '@/providers/types'
import { prepareToolExecution } from '@/providers/utils'

const mockGetApiKeyWithBYOK = apiKeyByokMockFns.mockGetApiKeyWithBYOK

const mockExecuteTool = toolsMockFns.mockExecuteTool
mockExecuteTool.mockImplementation(async () => ({ success: true, output: {} }))
const mockFilterModelSafeWorkspaceFileAttachments =
  workspaceFileSecretProvenanceMockFns.mockFilterModelSafeWorkspaceFileAttachments
mockFilterModelSafeWorkspaceFileAttachments.mockImplementation(async (attachments) => attachments)

const HOSTED_RATE_INPUT_COST = 0.340285
const HOSTED_RATE_OUTPUT_COST = 0.0387
const HOSTED_RATE_TOTAL_COST = HOSTED_RATE_INPUT_COST + HOSTED_RATE_OUTPUT_COST
const ARBITRARY_SCHEMA_CONTROL_KEYS = [
  '$schema',
  'format',
  'contentEncoding',
  'contentMediaType',
  'type',
] as const

function makeAnthropicResponse(): ProviderResponse {
  // Mirrors the shape produced by Anthropic core for a real BYOK execution
  // (gross hosted-rate cost was written into time-segment cost by the trace
  // enricher even though the block-level cost should be zeroed for BYOK).
  return {
    content: 'hello',
    model: 'claude-opus-4-6',
    tokens: { input: 68057, output: 1548, total: 69605 },
    cost: {
      input: HOSTED_RATE_INPUT_COST,
      output: HOSTED_RATE_OUTPUT_COST,
      total: HOSTED_RATE_TOTAL_COST,
      pricing: { input: 5.0, output: 25.0, updatedAt: '2026-04-01' },
    },
    timing: {
      startTime: '2026-04-30T21:27:37.878Z',
      endTime: '2026-04-30T21:28:19.836Z',
      duration: 41958,
      timeSegments: [
        {
          type: 'model',
          name: 'claude-opus-4-6',
          startTime: 1777584457878,
          endTime: 1777584499836,
          duration: 41958,
          tokens: { input: 68057, output: 1548, total: 69605 },
          cost: {
            input: HOSTED_RATE_INPUT_COST,
            output: HOSTED_RATE_OUTPUT_COST,
            total: HOSTED_RATE_TOTAL_COST,
          },
        },
      ],
    },
  }
}

function makeProviderTool(id: string, credential: string): ProviderToolConfig {
  return {
    id,
    description: id,
    params: { oauthCredential: credential },
    parameters: { type: 'object', properties: {}, required: [] },
  }
}

describe('executeProviderRequest — durable Agent continuation', () => {
  const tool = makeProviderTool('http_request', 'credential-1')
  const initialRequest: ProviderRequest = {
    model: 'gpt-4o',
    messages: [{ role: 'user', content: 'Finish the work.' }],
    tools: [tool],
    workflowId: 'workflow-1',
    executionId: 'execution-1',
    blockId: 'agent-1',
  }
  const toolMessage = (ids: string[]) => ({
    role: 'assistant',
    content: 'Looking up records.',
    tool_calls: ids.map((id) => ({
      id,
      type: 'function',
      function: { name: 'http_request', arguments: JSON.stringify({ key: id }) },
    })),
  })
  const response = (): ProviderResponse => ({
    content: 'Finished.',
    model: 'gpt-4o',
    tokens: { input: 2, output: 1, total: 3 },
    toolCalls: [],
  })

  beforeEach(() => {
    mockExecuteRequest.mockReset().mockImplementation(async () => response())
    mockExecuteTool.mockReset().mockResolvedValue({ success: true, output: { value: 'saved' } })
  })

  async function executeCall(request: ProviderRequest, id: string) {
    const configuredTool = request.tools![0]
    const { executionParams } = prepareToolExecution(configuredTool, { key: id }, request, id)
    return executeProviderTool(configuredTool.id, executionParams)
  }

  it.each([undefined, { role: 'user', content: 'Actual current input' }])(
    'does not bind a runtime history notice instead of current input %j',
    async (currentInput) => {
      const notice = { role: 'user', content: 'Some retained history was omitted.' }
      markConversationHistoryNotice(notice)
      const bindPrompt = vi.spyOn(conversationGeneration, 'bindConversationGenerationPrompt')
      try {
        await executeProviderRequest(
          'openai',
          { ...initialRequest, messages: [...(currentInput ? [currentInput] : []), notice] },
          { agentConversation: new AgentTurnStateMachine({ save: vi.fn() }) }
        )
        expect(bindPrompt).toHaveBeenCalledWith(expect.anything(), currentInput)
        const request = mockExecuteRequest.mock.calls[0][0] as ProviderRequest
        expect(isConversationHistoryNotice(request.messages!.at(-1)!)).toBe(true)
        expect(Object.keys(request.messages!.at(-1)!)).toEqual(['role', 'content'])
      } finally {
        bindPrompt.mockRestore()
      }
    }
  )

  it('carries completed work and usage to fallback without dispatching the tool again', async () => {
    const session = new AgentTurnStateMachine({ save: vi.fn() })
    mockExecuteRequest.mockImplementationOnce(async (request: ProviderRequest) => {
      await captureProviderConversationStep(request, 'chat-completions', toolMessage(['call-1']), {
        input: 7,
        output: 3,
      })
      await executeCall(request, 'call-1')
      throw new Error('Primary failed after the completed tool')
    })
    await expect(
      executeProviderRequest('openai', initialRequest, { agentConversation: session })
    ).rejects.toThrow('Primary failed')

    const result = (await executeProviderRequest(
      'groq',
      { ...initialRequest, model: 'llama-3.3-70b-versatile' },
      { agentConversation: session }
    )) as ProviderResponse

    expect(mockExecuteTool).toHaveBeenCalledTimes(1)
    const fallback = mockExecuteRequest.mock.calls[1][0] as ProviderRequest
    expect(fallback.messages).toEqual([
      ...initialRequest.messages!,
      expect.objectContaining({
        role: 'assistant',
        tool_calls: toolMessage(['call-1']).tool_calls,
      }),
      { role: 'tool', name: 'http_request', tool_call_id: 'call-1', content: '{"value":"saved"}' },
    ])
    expect(session.getPendingCalls()).toEqual([])
    expect(result.tokens).toMatchObject({ input: 9, output: 4, total: 13 })
  })

  it('restores a partial parallel batch and only retries the call without a recorded result', async () => {
    let checkpoint: AgentTurnState | undefined
    const session = new AgentTurnStateMachine({
      save: async (state) => {
        checkpoint = state
      },
    })
    mockExecuteRequest.mockImplementationOnce(async (request: ProviderRequest) => {
      await captureProviderConversationStep(
        request,
        'chat-completions',
        toolMessage(['done', 'pending'])
      )
      await executeCall(request, 'done')
      throw new Error('Process stopped before the other result was recorded')
    })
    await expect(
      executeProviderRequest('openai', initialRequest, { agentConversation: session })
    ).rejects.toThrow('Process stopped')
    const pendingIdentity = session.getPendingCalls()[0].invocationId
    const restored = new AgentTurnStateMachine({ save: vi.fn() }, checkpoint)

    await executeProviderRequest('openai', initialRequest, { agentConversation: restored })

    expect(mockExecuteTool).toHaveBeenCalledTimes(2)
    expect(mockExecuteTool.mock.calls.map((call) => (call[1] as { key: string }).key)).toEqual([
      'done',
      'pending',
    ])
    expect(mockExecuteTool.mock.calls[1][1]).toMatchObject({
      _context: { invocationId: pendingIdentity },
    })
    expect(restored.getPendingCalls()).toEqual([])
    const resumedRequest = mockExecuteRequest.mock.calls[1][0] as ProviderRequest
    expect(resumedRequest.messages?.filter((message) => message.role === 'tool')).toHaveLength(2)
    await executeProviderRequest('openai', initialRequest, { agentConversation: restored })
    expect(mockExecuteTool).toHaveBeenCalledTimes(2)
  })

  it('preserves the ordinary provider path without an Agent memory session', async () => {
    mockExecuteRequest.mockImplementationOnce(async (request: ProviderRequest) => {
      await captureProviderConversationStep(request, 'chat-completions', toolMessage(['call-1']))
      expect(request.resolveToolInvocationId).toBeUndefined()
      await executeCall(request, 'call-1')
      return response()
    })
    await executeProviderRequest('openai', initialRequest)
    await executeProviderRequest('openai', initialRequest)
    expect(mockExecuteTool).toHaveBeenCalledTimes(1)
    expect(mockExecuteRequest.mock.calls[1][0].messages).toEqual(initialRequest.messages)
  })

  it('returns a completed checkpoint after current authorization without another model call', async () => {
    const state: AgentTurnState = {
      version: 1,
      steps: [
        {
          id: 'final-step',
          assistant: { role: 'assistant', content: '{"answer":42}' },
          calls: [],
          results: [],
          usage: { input: 7, output: 3, cacheRead: 2 },
          cost: { input: 0.4, output: 0.6, total: 1 },
        },
      ],
      final: { content: '{"answer":42}', model: 'claude-opus-4-6' },
    }
    const restored = new AgentTurnStateMachine({ save: vi.fn() }, state)
    mockGetApiKeyWithBYOK.mockResolvedValueOnce({ apiKey: 'new-byok-key', isBYOK: true })

    const result = (await executeProviderRequest(
      'openai',
      { ...initialRequest, workspaceId: 'workspace-1' },
      { agentConversation: restored }
    )) as ProviderResponse

    expect(mockGetApiKeyWithBYOK).toHaveBeenCalledTimes(1)
    expect(mockAttachLargeFileRemoteUrls).not.toHaveBeenCalled()
    expect(mockUploadLargeFilesToProvider).not.toHaveBeenCalled()
    expect(mockExecuteRequest).not.toHaveBeenCalled()
    expect(mockExecuteTool).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      content: '{"answer":42}',
      model: 'claude-opus-4-6',
      tokens: { input: 7, output: 3, cacheRead: 2, total: 12 },
      cost: { input: 0.4, output: 0.6, total: 1 },
    })
  })

  it('adds previous usage once when a stream completion callback is repeated', async () => {
    const session = new AgentTurnStateMachine(
      { save: vi.fn() },
      {
        version: 1,
        steps: [
          {
            id: 'previous-step',
            assistant: { role: 'assistant', content: 'Partial answer' },
            calls: [],
            results: [],
            usage: { input: 7, output: 3 },
            cost: { input: 0.4, output: 0.6, total: 1 },
          },
        ],
      }
    )
    const onFullContent = vi.fn()
    const streaming: StreamingExecution = {
      stream: new ReadableStream(),
      onFullContent,
      execution: {
        success: true,
        logs: [],
        metadata: { startTime: '', duration: 0 },
        output: {
          content: 'Finished.',
          tokens: { input: 2, output: 1, total: 3 },
          cost: { input: 0, output: 0, total: 0 },
        },
      },
    }
    mockExecuteRequest.mockResolvedValueOnce(streaming)
    const result = (await executeProviderRequest(
      'openai',
      { ...initialRequest, stream: true },
      { agentConversation: session }
    )) as StreamingExecution

    await Promise.all([result.onFullContent?.('Finished.'), result.onFullContent?.('Finished.')])
    expect(result.execution.output.tokens).toMatchObject({ input: 9, output: 4, total: 13 })
    expect(result.execution.output.cost).toMatchObject({ input: 0.4, output: 0.6, total: 1 })
    expect(onFullContent).toHaveBeenCalledTimes(2)
  })

  it('retains prior billed usage when the finishing provider has no usage or cost', async () => {
    const session = new AgentTurnStateMachine(
      { save: vi.fn() },
      {
        version: 1,
        steps: [
          {
            id: 'previous-step',
            assistant: { role: 'assistant', content: 'Partial answer' },
            calls: [],
            results: [],
            usage: { input: 7, output: 3 },
            cost: { input: 0.4, output: 0.6, total: 1 },
          },
        ],
      }
    )
    mockExecuteRequest.mockResolvedValueOnce({ content: 'Finished.', model: 'gpt-4o' })

    const result = (await executeProviderRequest('openai', initialRequest, {
      agentConversation: session,
    })) as ProviderResponse

    expect(result.tokens).toMatchObject({ input: 7, output: 3, total: 10 })
    expect(result.cost).toMatchObject({ input: 0.4, output: 0.6, total: 1 })
  })

  it.each(['empty', 'cancelled', 'failed'])(
    'retains prior usage when a %s stream never calls onFullContent',
    async (exit) => {
      const session = new AgentTurnStateMachine(
        { save: vi.fn() },
        {
          version: 1,
          steps: [
            {
              id: 'previous-step',
              assistant: { role: 'assistant', content: 'Partial answer' },
              calls: [],
              results: [],
              usage: { input: 7, output: 3 },
              cost: { input: 0.4, output: 0.6, total: 1 },
            },
          ],
        }
      )
      mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'test-byok', isBYOK: true })
      const output: NormalizedBlockOutput = { content: '' }
      const writeUsage = () => {
        output.tokens = { input: 2, output: 1, cacheRead: 4, total: 7 }
        output.cost = { input: 2, output: 3, toolCost: 0.25, total: 5.25 }
      }
      const onFullContent = vi.fn()
      const streaming: StreamingExecution = {
        stream: new ReadableStream(
          {
            pull(controller) {
              writeUsage()
              if (exit === 'failed') controller.error(new Error('stream interrupted'))
              else controller.close()
            },
            cancel: writeUsage,
          },
          { highWaterMark: 0 }
        ),
        onFullContent,
        execution: {
          success: true,
          logs: [],
          metadata: { startTime: '', duration: 0 },
          output,
        },
      }
      mockExecuteRequest.mockResolvedValueOnce(streaming)
      const result = (await executeProviderRequest(
        'openai',
        { ...initialRequest, workspaceId: 'workspace-1', stream: true },
        { agentConversation: session }
      )) as StreamingExecution

      expect(output.tokens).toMatchObject({ input: 7, output: 3, total: 10 })
      expect(output.cost).toMatchObject({ input: 0.4, output: 0.6, total: 1 })
      if (exit === 'cancelled') await result.stream.cancel()
      else if (exit === 'failed')
        await expect(result.stream.getReader().read()).rejects.toThrow('stream interrupted')
      else await expect(result.stream.getReader().read()).resolves.toMatchObject({ done: true })

      expect(output.tokens).toMatchObject({ input: 9, output: 4, cacheRead: 4, total: 17 })
      expect(output.cost).toMatchObject({ input: 0.4, output: 0.6, toolCost: 0.25, total: 1.25 })
      expect({ ...output }.cost).toMatchObject({ total: 1.25 })
      expect(output.cost).toMatchObject({ total: 1.25 })
      expect(onFullContent).not.toHaveBeenCalled()
    }
  )

  it('does not replay pending tools after cancellation', async () => {
    const session = new AgentTurnStateMachine({ save: vi.fn() })
    mockExecuteRequest.mockImplementationOnce(async (request: ProviderRequest) => {
      await captureProviderConversationStep(request, 'chat-completions', toolMessage(['pending']))
      throw new Error('Process stopped')
    })
    await expect(
      executeProviderRequest('openai', initialRequest, { agentConversation: session })
    ).rejects.toThrow('Process stopped')
    const abort = new AbortController()
    abort.abort()
    await expect(
      executeProviderRequest(
        'openai',
        { ...initialRequest, abortSignal: abort.signal },
        {
          agentConversation: session,
        }
      )
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(mockExecuteTool).not.toHaveBeenCalled()
    expect(mockExecuteRequest).toHaveBeenCalledTimes(1)
  })

  it('propagates a nonretryable tool failure without another execution', async () => {
    const session = new AgentTurnStateMachine({ save: vi.fn() })
    const failure = Object.assign(new Error('Policy denied this operation'), { retryable: false })
    mockExecuteTool.mockRejectedValueOnce(failure)
    mockExecuteRequest.mockImplementationOnce(async (request: ProviderRequest) => {
      await captureProviderConversationStep(request, 'chat-completions', toolMessage(['call-1']))
      await executeCall(request, 'call-1')
      return response()
    })
    await expect(
      executeProviderRequest('openai', initialRequest, { agentConversation: session })
    ).rejects.toBe(failure)
    expect(mockExecuteTool).toHaveBeenCalledTimes(1)
    expect(mockExecuteRequest).toHaveBeenCalledTimes(1)
  })
})

describe('executeProviderRequest — tool identities', () => {
  it.each([
    ['a later upload fails', true],
    ['the request succeeds', false],
  ])('deletes the files a dry run uploaded when %s', async (_, uploadFails) => {
    const removeLanded = vi.fn(async () => {})
    mockUploadLargeFilesToProvider.mockImplementationOnce(
      async (_request, _provider, _context, removals: Array<() => Promise<void>>) => {
        removals.push(removeLanded)
        if (uploadFails) throw new Error('The second upload failed')
      }
    )
    if (!uploadFails) {
      mockExecuteRequest.mockResolvedValueOnce({ content: 'ready', model: 'test-model' })
    }
    const executionContext = { workflowId: 'workflow-1', sideEffects: {} } as ExecutionContext

    const settled = executeProviderRequest('openai', { model: 'test-model' }, { executionContext })

    if (uploadFails) {
      await expect(settled).rejects.toThrow('The second upload failed')
      expect(mockExecuteRequest).not.toHaveBeenCalled()
    } else {
      await expect(settled).resolves.toMatchObject({ content: 'ready' })
    }
    expect(removeLanded).toHaveBeenCalledTimes(1)
  })

  it('passes trusted execution context to both attachment authorization stages without serializing it', async () => {
    const executionContext = {
      workflowId: 'workflow-1',
      workspaceId: 'workspace-1',
      executionId: 'execution-1',
    } as ExecutionContext
    mockExecuteRequest.mockResolvedValueOnce({ content: 'ready', model: 'test-model' })
    await executeProviderRequest('anthropic', { model: 'test-model' }, { executionContext })
    expect(mockAttachLargeFileRemoteUrls).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'test-model' }),
      'anthropic',
      executionContext
    )
    expect(mockUploadLargeFilesToProvider).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'test-model' }),
      'anthropic',
      executionContext,
      []
    )
    expect(mockExecuteRequest.mock.calls[0][0]).not.toHaveProperty('executionContext')
    expect(mockExecuteRequest.mock.calls[0][0]).not.toHaveProperty('principal')
  })

  it('sends unique opaque ids and projects provider aliases out of the response', async () => {
    const tools = [
      makeProviderTool('gmail_send', 'credential-a'),
      makeProviderTool('gmail_send', 'credential-b'),
    ]
    mockExecuteRequest.mockImplementationOnce(async (request) => {
      const alias = request.tools[1].id
      expect(request.tools.map((tool: ProviderToolConfig) => tool.id)).toEqual([
        'gmail_send',
        'gmail_send__sim_2',
      ])
      expect(alias).not.toContain('credential-b')
      return {
        content: 'sent',
        model: 'test-model',
        toolCalls: [{ name: alias, arguments: {} }],
        timing: {
          startTime: 'start',
          endTime: 'end',
          duration: 1,
          timeSegments: [{ type: 'tool', name: alias, startTime: 0, endTime: 1, duration: 1 }],
        },
      }
    })

    const response = (await executeProviderRequest('anthropic', {
      model: 'test-model',
      tools,
    })) as ProviderResponse

    expect(response.toolCalls?.[0].name).toBe('gmail_send')
    expect(response.timing?.timeSegments?.[0].name).toBe('gmail_send')
    expect(tools[1].params.oauthCredential).toBe('credential-b')
  })

  it('keeps the alias map active while a streaming provider executes the selected instance', async () => {
    const tools = [
      makeProviderTool('gmail_send', 'credential-a'),
      makeProviderTool('gmail_send', 'credential-b'),
    ]
    mockExecuteRequest.mockImplementationOnce(async (request) => {
      const selected = request.tools[1] as ProviderToolConfig
      const output: NormalizedBlockOutput = {
        toolCalls: { list: [], count: 0 },
        providerTiming: { startTime: 'start', endTime: 'end', duration: 0, timeSegments: [] },
      }
      return {
        streamFormat: 'agent-events-v1',
        stream: new ReadableStream<AgentStreamEvent>({
          async pull(controller) {
            await executeProviderTool(selected.id, selected.params)
            output.toolCalls = { list: [{ name: selected.id }], count: 1 }
            controller.enqueue({ type: 'tool_call_start', id: 'call-1', name: selected.id })
            controller.close()
          },
        }),
        execution: { success: true, output },
      }
    })

    const response = await executeProviderRequest('anthropic', {
      model: 'test-model',
      tools,
    })
    expect(response).not.toBeInstanceOf(ReadableStream)
    expect(response).toHaveProperty('stream')
    const streaming = response as StreamingExecution
    const reader = (streaming.stream as ReadableStream<AgentStreamEvent>).getReader()
    const event = await reader.read()
    await reader.read()

    expect(mockExecuteTool).toHaveBeenCalledWith(
      'gmail_send',
      { oauthCredential: 'credential-b' },
      expect.any(Object)
    )
    expect(event.value).toEqual({ type: 'tool_call_start', id: 'call-1', name: 'gmail_send' })
    expect(streaming.execution.output.toolCalls?.list[0].name).toBe('gmail_send')
  })
})

describe('executeProviderRequest — BYOK regression', () => {
  it('zeroes block-level model cost for BYOK callers (existing behavior)', async () => {
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'sk-byok', isBYOK: true })
    mockExecuteRequest.mockResolvedValue(makeAnthropicResponse())

    const result = (await executeProviderRequest('anthropic', {
      model: 'claude-opus-4-6',
      workspaceId: 'ws-1',
    })) as ProviderResponse

    expect(result.cost?.total).toBe(0)
    expect(result.cost?.input).toBe(0)
    expect(result.cost?.output).toBe(0)
  })

  it('zeroes per-segment model cost for BYOK callers so trace aggregation does not re-charge', async () => {
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'sk-byok', isBYOK: true })
    mockExecuteRequest.mockResolvedValue(makeAnthropicResponse())

    const result = (await executeProviderRequest('anthropic', {
      model: 'claude-opus-4-6',
      workspaceId: 'ws-1',
    })) as ProviderResponse

    const segment = result.timing?.timeSegments?.[0]
    expect(segment?.cost).toBeDefined()
    expect(segment?.cost?.input).toBe(0)
    expect(segment?.cost?.output).toBe(0)
    expect(segment?.cost?.total).toBe(0)
    // Tokens must be preserved so the UI still displays usage even when
    // BYOK callers are not billed.
    expect(segment?.tokens?.input).toBe(68057)
    expect(segment?.tokens?.output).toBe(1548)
  })

  it('does not zero per-segment cost for non-BYOK hosted callers', async () => {
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'sk-rotating', isBYOK: false })
    mockExecuteRequest.mockResolvedValue(makeAnthropicResponse())

    const result = (await executeProviderRequest('anthropic', {
      model: 'claude-opus-4-6',
      workspaceId: 'ws-1',
    })) as ProviderResponse

    const segment = result.timing?.timeSegments?.[0]
    expect(segment?.cost?.total).toBeCloseTo(HOSTED_RATE_TOTAL_COST, 6)
  })

  /**
   * Provider cost is now preferred over recomputation, because only the
   * provider knows its cache tiers. Tool cost is the hazard in that branch:
   * `executeProviderRequest` re-derives it from `toolResults`, so a provider
   * that folded it into its own total must not have it counted twice.
   */
  it('counts a provider-folded tool cost exactly once', async () => {
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'sk-rotating', isBYOK: false })
    mockExecuteRequest.mockResolvedValue({
      content: 'hi',
      model: 'claude-opus-4-6',
      tokens: { input: 100, output: 50, total: 150 },
      cost: {
        input: 0.0005,
        output: 0.00125,
        total: 0.00675,
        toolCost: 0.005,
        pricing: { input: 5.0, output: 25.0, updatedAt: '2026-04-01' },
      },
      toolResults: [{ cost: { total: 0.005 } }],
    } as ProviderResponse)

    const result = (await executeProviderRequest('anthropic', {
      model: 'claude-opus-4-6',
      workspaceId: 'ws-1',
    })) as ProviderResponse

    expect(result.cost?.toolCost).toBeCloseTo(0.005, 8)
    expect(result.cost?.total).toBeCloseTo(0.00675, 8)
  })

  it('adds failed Function cost once alongside successful tool results', async () => {
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'sk-byok', isBYOK: true })
    mockExecuteTool.mockResolvedValueOnce({
      success: false,
      output: { cost: { total: 0.004 } },
      error: 'execution failed',
    })
    mockExecuteRequest.mockImplementationOnce(async () => {
      const execution = await executeProviderTool('function_execute', {})
      expect(execution.rawResponse.success).toBe(false)
      return {
        ...makeAnthropicResponse(),
        toolResults: [{ cost: { total: 0.005 } }],
      } as ProviderResponse
    })

    const result = (await executeProviderRequest('anthropic', {
      model: 'claude-opus-4-6',
      workspaceId: 'ws-1',
      tools: [makeProviderTool('function_execute', 'credential')],
    })) as ProviderResponse

    expect(result.cost).toMatchObject({ input: 0, output: 0 })
    expect(result.cost?.toolCost).toBeCloseTo(0.009, 8)
    expect(result.cost?.total).toBeCloseTo(0.009, 8)
  })

  /**
   * Gemini hands the same cost object to its response and its model segment.
   * Adding tool cost by mutation would charge it to the segment too.
   */
  it('does not leak tool cost into a segment sharing the provider cost object', async () => {
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'sk-rotating', isBYOK: false })
    envFlagsMockFns.getCostMultiplier.mockReturnValue(1)
    const sharedCost = {
      input: 0.0005,
      output: 0.00125,
      total: 0.00175,
      pricing: { input: 5.0, output: 25.0, updatedAt: '2026-04-01' },
    }
    mockExecuteRequest.mockResolvedValue({
      content: 'hi',
      model: 'claude-opus-4-6',
      tokens: { input: 100, output: 50, total: 150 },
      cost: sharedCost,
      toolResults: [{ cost: { total: 0.004 } }],
      timing: {
        startTime: '2026-04-30T21:27:37.878Z',
        endTime: '2026-04-30T21:27:38.000Z',
        duration: 122,
        timeSegments: [
          {
            type: 'model',
            name: 'claude-opus-4-6',
            startTime: 1777584457878,
            endTime: 1777584457940,
            duration: 62,
            cost: sharedCost,
          },
        ],
      },
    } as ProviderResponse)

    const result = (await executeProviderRequest('anthropic', {
      model: 'claude-opus-4-6',
      workspaceId: 'ws-1',
    })) as ProviderResponse

    expect(result.cost?.total).toBeCloseTo(0.00575, 8)
    expect(result.timing?.timeSegments?.[0]?.cost?.total).toBeCloseTo(0.00175, 8)
  })

  it('keeps the provider cost rather than recomputing it from tokens', async () => {
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'sk-rotating', isBYOK: false })
    // Cache-tier pricing this layer cannot rebuild from `tokens` alone.
    mockExecuteRequest.mockResolvedValue({
      content: 'hi',
      model: 'claude-opus-4-6',
      tokens: { input: 100, output: 50, total: 150, cacheRead: 900, cacheWrite: 400 },
      cost: {
        input: 0.0123,
        output: 0.00125,
        total: 0.01355,
        pricing: { input: 5.0, output: 25.0, updatedAt: '2026-04-01' },
      },
    } as ProviderResponse)

    const result = (await executeProviderRequest('anthropic', {
      model: 'claude-opus-4-6',
      workspaceId: 'ws-1',
    })) as ProviderResponse

    expect(result.cost?.input).toBeCloseTo(0.0123, 8)
    expect(result.cost?.total).toBeCloseTo(0.01355, 8)
  })

  it('preserves tool segment cost (BYOK does not suppress tool charges)', async () => {
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'sk-byok', isBYOK: true })
    const responseWithToolSegment: ProviderResponse = {
      content: 'hi',
      model: 'claude-opus-4-6',
      tokens: { input: 100, output: 50, total: 150 },
      cost: {
        input: 0.0005,
        output: 0.00125,
        total: 0.00175,
        pricing: { input: 5.0, output: 25.0, updatedAt: '2026-04-01' },
      },
      timing: {
        startTime: '2026-04-30T21:27:37.878Z',
        endTime: '2026-04-30T21:27:38.000Z',
        duration: 122,
        timeSegments: [
          {
            type: 'model',
            name: 'claude-opus-4-6',
            startTime: 1777584457878,
            endTime: 1777584457940,
            duration: 62,
            cost: { input: 0.0005, output: 0.00125, total: 0.00175 },
          },
          {
            type: 'tool',
            name: 'firecrawl_scrape',
            startTime: 1777584457940,
            endTime: 1777584458000,
            duration: 60,
            cost: { total: 0.01 },
          },
        ],
      },
    }
    mockExecuteRequest.mockResolvedValue(responseWithToolSegment)

    const result = (await executeProviderRequest('anthropic', {
      model: 'claude-opus-4-6',
      workspaceId: 'ws-1',
    })) as ProviderResponse

    const [model, tool] = result.timing!.timeSegments!
    expect(model.cost?.total).toBe(0)
    expect(tool.type).toBe('tool')
    expect(tool.cost?.total).toBe(0.01)
  })

  it('zeroes per-segment cost on streaming responses for BYOK callers', async () => {
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'sk-byok', isBYOK: true })
    const segments = [
      {
        type: 'model' as const,
        name: 'claude-opus-4-6',
        startTime: 1777584457878,
        endTime: 1777584499836,
        duration: 41958,
        cost: {
          input: HOSTED_RATE_INPUT_COST,
          output: HOSTED_RATE_OUTPUT_COST,
          total: HOSTED_RATE_TOTAL_COST,
        },
      },
    ]
    const streamingResponse = {
      stream: new ReadableStream(),
      execution: {
        success: true,
        output: {
          content: '',
          model: 'claude-opus-4-6',
          tokens: { input: 0, output: 0, total: 0 },
          providerTiming: {
            startTime: '2026-04-30T21:27:37.878Z',
            endTime: '2026-04-30T21:28:19.836Z',
            duration: 41958,
            timeSegments: segments,
          },
          cost: {
            input: HOSTED_RATE_INPUT_COST,
            output: HOSTED_RATE_OUTPUT_COST,
            total: HOSTED_RATE_TOTAL_COST,
          },
        },
        logs: [],
      },
    }
    mockExecuteRequest.mockResolvedValue(streamingResponse)

    await executeProviderRequest('anthropic', {
      model: 'claude-opus-4-6',
      workspaceId: 'ws-1',
      stream: true,
    })

    expect(segments[0].cost.total).toBe(0)
    expect(segments[0].cost.input).toBe(0)
    expect(segments[0].cost.output).toBe(0)
  })
})

/**
 * Streaming and non-streaming must charge identically. Providers price tokens
 * inside the stream drain without knowing key provenance or the margin, so the
 * shared policy is installed on the live output before the stream is returned.
 */
describe('executeProviderRequest — retired models', () => {
  it('runs a retired model on its successor, keyed and capped for the successor', async () => {
    const retired = PROVIDER_DEFINITIONS.anthropic.models.find(
      (model) => model.sunset?.status === 'deprecated' && model.sunset.replacedBy
    )
    const successor = getModelSuccessor(retired?.id)
    const cap = successor ? getModelCapabilities(successor)?.maxOutputTokens : undefined
    expect(retired && successor && cap).toBeTruthy()
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'sk-rotating', isBYOK: false })
    mockExecuteRequest.mockResolvedValue({
      content: 'ok',
      model: successor,
      tokens: { input: 10, output: 5, total: 15 },
    })

    await executeProviderRequest('anthropic', {
      model: retired?.id as string,
      workspaceId: 'ws-1',
      maxTokens: (cap as number) + 1000,
    })

    expect(mockGetApiKeyWithBYOK.mock.calls[0][1]).toBe(successor)
    expect(mockExecuteRequest.mock.calls[0][0]).toMatchObject({ model: successor, maxTokens: cap })
  })
})

describe('executeProviderRequest — rejected key attribution', () => {
  afterEach(resetEnvFlagsMock)

  const keyRejection = () =>
    Object.assign(new Error('Incorrect API key provided'), {
      name: 'ProviderError',
      cause: Object.assign(new Error('Incorrect API key provided'), { status: 401 }),
    })

  async function rejectionOn(source: string, hosted: boolean, rejection: unknown = keyRejection()) {
    setEnvFlags({ isHosted: hosted })
    mockGetApiKeyWithBYOK.mockResolvedValueOnce({ apiKey: 'sk-key', isBYOK: false, source })
    mockExecuteRequest.mockRejectedValueOnce(rejection)
    return executeProviderRequest('openai', { model: 'gpt-4o', workspaceId: 'ws-1' }).catch(
      (error: unknown) => error
    )
  }

  it.each([
    ['a workspace BYOK key', 'workspace', true],
    ['a key from the block field', 'caller', true],
    ["a self-hosted deployment's env key", 'deployment', false],
  ])("logs the provider's rejection of %s as the author's failure", async (_, source, hosted) => {
    expect(classifyFailure(await rejectionOn(source, hosted))).toBe('user')
  })

  it.each([
    ["Sim's hosted key", 'hosted'],
    ["the deployment's own key on hosted Sim", 'deployment'],
  ])("keeps the provider's rejection of %s internal so it pages", async (_, source) => {
    expect(classifyFailure(await rejectionOn(source, true))).toBe('internal')
  })

  it.each([
    ['workspace', false, 'user'],
    ['hosted', true, 'internal'],
  ])(
    'attributes a %s key rejected mid-stream, after the provider call returned',
    async (source, hosted, kind) => {
      setEnvFlags({ isHosted: hosted })
      mockGetApiKeyWithBYOK.mockResolvedValueOnce({ apiKey: 'sk-key', isBYOK: false, source })
      const rejection = keyRejection()
      let reads = 0
      mockExecuteRequest.mockResolvedValueOnce({
        stream: new ReadableStream({
          pull(controller) {
            if (reads++ === 0) controller.enqueue('partial')
            else controller.error(rejection)
          },
        }),
        execution: {
          success: true,
          output: { content: '', model: 'gpt-4o', tokens: { input: 0, output: 0, total: 0 } },
          logs: [],
        },
      })

      const response = (await executeProviderRequest('openai', {
        model: 'gpt-4o',
        workspaceId: 'ws-1',
        stream: true,
      })) as StreamingExecution
      const reader = response.stream.getReader()
      await reader.read()
      const error = await reader.read().catch((caught: unknown) => caught)

      expect(error).toBe(rejection)
      expect(classifyFailure(error)).toBe(kind)
    }
  )

  /** The AWS SDK's shape: the status is only in `$metadata`, under the provider's own wrapper. */
  const bedrockKeyRejection = () =>
    new ProviderError(
      'The security token included in the request is invalid.',
      { startTime: '', endTime: '', duration: 0 },
      {
        cause: new BedrockRuntimeServiceException({
          name: 'UnrecognizedClientException',
          $fault: 'client',
          $metadata: { httpStatusCode: 403 },
          message: 'The security token included in the request is invalid.',
        }),
      }
    )

  it.each([
    ["the author's AWS keys", 'caller', true, 'user'],
    ["a self-hosted deployment's AWS credentials", 'deployment', false, 'user'],
    ["Sim's own AWS credentials on hosted Sim", 'deployment', true, 'internal'],
  ])("attributes Bedrock's rejection of %s by who owns them", async (_, source, hosted, kind) => {
    expect(classifyFailure(await rejectionOn(source, hosted, bedrockKeyRejection()))).toBe(kind)
  })

  it('leaves a provider failure that is not a key rejection to its own status', async () => {
    const outage = Object.assign(new Error('Service unavailable'), { status: 503 })
    expect(classifyFailure(await rejectionOn('workspace', true, outage))).toBe('third_party_server')
  })
})

describe('executeProviderRequest — stored BYOK endpoint', () => {
  const litellmResponse = (): ProviderResponse => ({
    content: 'hi',
    model: 'litellm/llama-3',
    tokens: { input: 1, output: 1, total: 2 },
  })
  const forwardedEndpoint = () => {
    const call = mockExecuteRequest.mock.calls.at(-1)
    if (!call) throw new Error('no provider request was sent')
    return (call[0] as ProviderRequest).byokBaseUrl
  }

  beforeEach(() => {
    mockExecuteRequest.mockReset()
    mockExecuteRequest.mockResolvedValue(litellmResponse())
  })

  it.each([
    ['with a workspace', 'ws-1'],
    ['without a workspace', undefined],
  ])('discards a caller-supplied endpoint %s', async (_label, workspaceId) => {
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'empty', isBYOK: false })

    await executeProviderRequest('litellm', {
      model: 'litellm/llama-3',
      workspaceId,
      byokBaseUrl: 'http://169.254.169.254',
    })

    expect(forwardedEndpoint()).toBeUndefined()
  })

  it('forwards the endpoint key resolution stored with the workspace entry', async () => {
    mockGetApiKeyWithBYOK.mockResolvedValue({
      apiKey: 'workspace-key',
      isBYOK: true,
      scope: 'workspace',
      baseUrl: 'https://litellm.example.com',
    })

    await executeProviderRequest('litellm', {
      model: 'litellm/llama-3',
      workspaceId: 'ws-1',
      byokBaseUrl: 'http://169.254.169.254',
    })

    expect(forwardedEndpoint()).toBe('https://litellm.example.com')
  })
})

describe('executeProviderRequest — streaming cost policy', () => {
  beforeEach(() => {
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'sk-rotating', isBYOK: false })
  })

  afterEach(resetEnvFlagsMock)

  function makeStreamingExecution(initialCost?: Record<string, number>) {
    return {
      stream: new ReadableStream(),
      execution: {
        success: true,
        output: {
          content: '',
          model: 'claude-opus-4-6',
          tokens: { input: 0, output: 0, total: 0 },
          ...(initialCost ? { cost: initialCost } : {}),
        },
        logs: [],
      },
    }
  }

  it('applies the cost multiplier to cost the provider writes while streaming', async () => {
    envFlagsMockFns.getCostMultiplier.mockReturnValue(2)
    const streaming = makeStreamingExecution()
    mockExecuteRequest.mockResolvedValue(streaming)

    await executeProviderRequest('anthropic', {
      model: 'claude-opus-4-6',
      workspaceId: 'ws-1',
      stream: true,
    })

    streaming.execution.output.cost = { input: 1, output: 2, total: 3 }

    expect(streaming.execution.output.cost).toMatchObject({ input: 2, output: 4, total: 6 })
  })

  it('does not charge for models Sim does not host', async () => {
    const streaming = {
      stream: new ReadableStream(),
      execution: {
        success: true,
        output: {
          content: '',
          model: 'llama-3.3-70b-versatile',
          tokens: { input: 0, output: 0, total: 0 },
        },
        logs: [],
      },
    }
    mockExecuteRequest.mockResolvedValue(streaming)

    await executeProviderRequest('groq', {
      model: 'llama-3.3-70b-versatile',
      workspaceId: 'ws-1',
      stream: true,
    })

    streaming.execution.output.cost = { input: 0.5, output: 1.5, total: 2 }

    expect(streaming.execution.output.cost).toMatchObject({ input: 0, output: 0, total: 0 })
  })

  it('keeps tool cost from a settled stream that priced its tools before returning', async () => {
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'sk-byok', isBYOK: true })
    const streaming = makeStreamingExecution({
      input: 0.01,
      output: 0.02,
      total: 0.035,
      toolCost: 0.005,
    })
    mockExecuteRequest.mockResolvedValue(streaming)

    await executeProviderRequest('anthropic', {
      model: 'claude-opus-4-6',
      workspaceId: 'ws-1',
      stream: true,
    })

    expect(streaming.execution.output.cost).toMatchObject({
      input: 0,
      output: 0,
      total: 0.005,
      toolCost: 0.005,
    })
  })
})

describe('executeProviderRequest — caller-prepared model input', () => {
  beforeEach(() => {
    mockExecuteRequest.mockResolvedValue({
      content: 'ok',
      model: 'test-model',
      tokens: { input: 1, output: 1, total: 2 },
    } as ProviderResponse)
  })

  it('does not rescan or rewrite a caller-prepared provider request', async () => {
    const secret = 'quoted"secret\\with\nnewline'
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'TOKEN', plaintext: secret, encryptedValue: 'ciphertext' },
    ])
    registry.recordResolved('TOKEN', secret)

    await executeProviderRequest(
      'anthropic',
      {
        model: 'test-model',
        apiKey: secret,
        systemPrompt: `system ${secret}`,
        context: `context ${secret}`,
        messages: [
          {
            role: 'user',
            content: `message ${secret} __var_TOKEN`,
            files: [
              {
                id: 'file-1',
                name: `${secret}.txt`,
                url: '/file',
                size: 4,
                type: 'text/plain',
                key: 'file-key',
                base64: 'c2FmZQ==',
              },
            ],
          },
          {
            role: 'assistant',
            content: null,
            name: 'assistant-safe',
            function_call: {
              name: 'legacy-safe',
              arguments: JSON.stringify({ value: secret }),
            },
            tool_calls: [
              {
                id: `call-${secret}`,
                type: 'function',
                function: {
                  name: 'tool-safe',
                  arguments: JSON.stringify({ value: secret }),
                },
              },
            ],
            tool_call_id: `result-${secret}`,
          },
        ],
        tools: [
          {
            id: 'custom_tool',
            name: 'Safe Tool',
            description: `Description ${secret}`,
            params: { runtimeSecret: secret },
            parameters: {
              type: 'object',
              properties: { value: { type: 'string', description: secret } },
              required: [],
            },
          },
        ],
        responseFormat: {
          name: 'safe_result',
          schema: {
            type: 'object',
            properties: { value: { type: 'string', description: secret } },
          },
        },
        environmentVariables: { TOKEN: secret },
        workflowVariables: { raw: secret },
      },
      { resolvedSecretTraceRegistry: registry }
    )

    const sent = mockExecuteRequest.mock.calls[0][0]
    expect(sent.systemPrompt).toBe(`system ${secret}`)
    expect(sent.context).toBe(`context ${secret}`)
    expect(sent.messages[0].content).toBe(`message ${secret} __var_TOKEN`)
    expect(sent.messages[0].files[0]).toMatchObject({
      name: `${secret}.txt`,
      base64: 'c2FmZQ==',
    })
    expect(sent.messages[1]).toMatchObject({
      name: 'assistant-safe',
      function_call: {
        name: 'legacy-safe',
        arguments: JSON.stringify({ value: secret }),
      },
      tool_calls: [
        {
          id: `call-${secret}`,
          function: {
            name: 'tool-safe',
            arguments: JSON.stringify({ value: secret }),
          },
        },
      ],
      tool_call_id: `result-${secret}`,
    })
    expect(sent.tools[0]).toMatchObject({
      name: 'Safe Tool',
      description: `Description ${secret}`,
      params: { runtimeSecret: secret },
      parameters: {
        properties: { value: { description: secret } },
      },
    })
    expect(sent.responseFormat).toMatchObject({
      name: 'safe_result',
      schema: {
        properties: { value: { description: secret } },
      },
    })
    expect(sent.apiKey).toBe(secret)
    expect(sent.environmentVariables).toEqual({ TOKEN: secret })
    expect(sent.workflowVariables).toEqual({ raw: secret })
    expect(JSON.stringify(sent)).toContain('__var_TOKEN')
  })

  it('does not infer provenance from a dormant request environment map', async () => {
    const registry = new ResolvedSecretTraceRegistry()

    await executeProviderRequest(
      'anthropic',
      {
        model: 'test-model',
        messages: [{ role: 'user', content: 'Use runtime-secret' }],
        environmentVariables: { RUNTIME_TOKEN: 'runtime-secret' },
      },
      { resolvedSecretTraceRegistry: registry }
    )

    expect(mockExecuteRequest.mock.calls[0][0].messages[0].content).toBe('Use runtime-secret')
    expect(registry.getActiveMatches()).toEqual([])
  })

  it('does not let dormant low-entropy secrets invalidate ordinary prompts or JSON Schema', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'TYPE_SECRET', plaintext: 'string', encryptedValue: 'encrypted-type' },
      { name: 'BOOLEAN_SECRET', plaintext: 'true', encryptedValue: 'encrypted-boolean' },
    ])

    await executeProviderRequest(
      'openai',
      {
        model: 'test-model',
        systemPrompt: 'Return a string when the statement is true.',
        responseFormat: {
          name: 'ordinary_response',
          schema: {
            type: 'object',
            properties: { message: { type: 'string' } },
            required: ['message'],
            additionalProperties: false,
          },
        },
      },
      { resolvedSecretTraceRegistry: registry }
    )

    expect(mockExecuteRequest.mock.calls[0][0]).toMatchObject({
      systemPrompt: 'Return a string when the statement is true.',
      responseFormat: {
        schema: {
          type: 'object',
          properties: { message: { type: 'string' } },
          required: ['message'],
          additionalProperties: false,
        },
      },
    })
    expect(registry.getActiveMatches()).toEqual([])
  })

  it('does not carry an earlier active secret into unrelated public schema grammar', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'TYPE_SECRET', plaintext: 'string', encryptedValue: 'encrypted-type' },
    ])
    registry.recordResolved('TYPE_SECRET', 'string')

    await executeProviderRequest(
      'openai',
      {
        model: 'test-model',
        systemPrompt: 'Choose a loading status',
        responseFormat: {
          name: 'loading_status',
          schema: {
            type: 'object',
            properties: { message: { type: 'string' } },
            required: ['message'],
            additionalProperties: false,
          },
        },
      },
      { resolvedSecretTraceRegistry: registry }
    )

    expect(mockExecuteRequest.mock.calls.at(-1)?.[0]).toMatchObject({
      systemPrompt: 'Choose a loading status',
      responseFormat: {
        name: 'loading_status',
        schema: {
          type: 'object',
          properties: { message: { type: 'string' } },
          required: ['message'],
          additionalProperties: false,
        },
      },
    })
  })

  it('preserves public prompt and schema text that equals an active secret', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'SCHEMA_KEY', plaintext: 'messages', encryptedValue: 'encrypted-schema-key' },
    ])
    registry.recordResolved('SCHEMA_KEY', 'messages')

    await executeProviderRequest(
      'openai',
      {
        model: 'test-model',
        systemPrompt: 'Choose loading messages',
        messages: [{ role: 'user', content: 'Select messages for this request' }],
        responseFormat: {
          name: 'loading_messages',
          schema: {
            type: 'object',
            properties: { messages: { type: 'array', items: { type: 'string' } } },
            required: ['messages'],
            additionalProperties: false,
          },
        },
      },
      { resolvedSecretTraceRegistry: registry }
    )

    const sent = mockExecuteRequest.mock.calls.at(-1)?.[0]
    expect(sent).toMatchObject({
      systemPrompt: 'Choose loading messages',
      messages: [{ role: 'user', content: 'Select messages for this request' }],
      responseFormat: {
        name: 'loading_messages',
        schema: {
          properties: { messages: { type: 'array', items: { type: 'string' } } },
        },
      },
    })
  })

  it('preserves response-format control text without inventing replacement names', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'UNDERSCORE', plaintext: '_', encryptedValue: 'encrypted-underscore' },
    ])
    registry.recordResolved('UNDERSCORE', '_')

    await executeProviderRequest(
      'openai',
      {
        model: 'test-model',
        messages: [{ role: 'user', content: 'Continue safely' }],
        responseFormat: {
          name: 'unsafe_name',
          schema: { type: 'object', properties: {} },
        },
      },
      { resolvedSecretTraceRegistry: registry }
    )

    expect(mockExecuteRequest.mock.calls.at(-1)?.[0]).toMatchObject({
      messages: [{ role: 'user', content: 'Continue safely' }],
      responseFormat: {
        name: 'unsafe_name',
        schema: { type: 'object', properties: {} },
      },
    })
  })

  it('leaves provider schema validation to the provider adapter', async () => {
    const registry = new ResolvedSecretTraceRegistry()
    const oversizedSchema = { allOf: new Array(100_001) }

    for (const schema of [{ properties: { field: 'not-a-schema' } }, oversizedSchema]) {
      mockExecuteRequest.mockClear()
      await executeProviderRequest(
        'openai',
        {
          model: 'test-model',
          messages: [{ role: 'user', content: 'Continue safely' }],
          tools: [
            {
              id: 'unsafe_tool',
              name: 'Unsafe tool',
              description: 'Invalid optional schema',
              params: {},
              parameters: schema,
            },
          ],
          responseFormat: { name: 'unsafe_response', schema },
        },
        { resolvedSecretTraceRegistry: registry }
      )

      expect(mockExecuteRequest.mock.calls.at(-1)?.[0]).toMatchObject({
        messages: [{ role: 'user', content: 'Continue safely' }],
        tools: [expect.objectContaining({ id: 'unsafe_tool', parameters: schema })],
        responseFormat: { name: 'unsafe_response', schema },
      })
    }
  })

  it('keeps attachment metadata raw through storage resolution and provider upload', async () => {
    const secret = 'attachment-secret'
    const rawStorageKey = `workspace/raw-${secret}/document.pdf`
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'TOKEN', plaintext: secret, encryptedValue: 'ciphertext' },
    ])
    registry.recordResolved('TOKEN', secret)

    await executeProviderRequest(
      'openai',
      {
        model: 'test-model',
        messages: [
          {
            role: 'user',
            content: 'Review this attachment',
            files: [
              {
                id: 'file-1',
                name: `report-${secret}.pdf`,
                url: '/file',
                size: 20 * 1024 * 1024,
                type: 'application/pdf',
                key: rawStorageKey,
              },
            ],
          },
        ],
      },
      { resolvedSecretTraceRegistry: registry }
    )

    const attachmentRequest = mockAttachLargeFileRemoteUrls.mock.calls[0][0]
    const uploadRequest = mockUploadLargeFilesToProvider.mock.calls[0][0]
    expect(attachmentRequest.messages[0].files[0]).toMatchObject({
      name: `report-${secret}.pdf`,
      key: rawStorageKey,
    })
    expect(uploadRequest).toBe(attachmentRequest)
    expect(mockExecuteRequest.mock.calls[0][0].messages[0].files[0]).toMatchObject({
      name: `report-${secret}.pdf`,
      key: rawStorageKey,
    })
  })

  it.each([
    { stream: false, includeSafeFile: false },
    { stream: false, includeSafeFile: true },
    { stream: true, includeSafeFile: false },
    { stream: true, includeSafeFile: true },
  ])(
    'continues with an attachment error notice (stream=$stream, mixed=$includeSafeFile)',
    async ({ stream, includeSafeFile }) => {
      const unsafe = {
        id: 'wf-unsafe',
        name: 'private-filename.txt',
        url: '/private-file-url',
        size: 10,
        type: 'text/plain',
        key: 'workspace/ws-1/private-storage-key.txt',
        base64: 'private-file-bytes',
      }
      const safe = {
        ...unsafe,
        id: 'wf-safe',
        name: 'safe.txt',
        url: '/safe',
        key: 'safe-key',
        base64: 'safe-bytes',
      }
      const safeFiles = includeSafeFile ? [safe] : []
      mockFilterModelSafeWorkspaceFileAttachments.mockResolvedValueOnce(safeFiles)
      const messages = [
        { role: 'user' as const, content: 'Earlier context' },
        {
          role: 'user' as const,
          content: includeSafeFile ? 'Review files' : null,
          files: [...safeFiles, unsafe],
        },
      ]
      const originalMessages = structuredClone(messages)
      if (stream) {
        mockExecuteRequest.mockResolvedValueOnce({
          stream: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('ok'))
              controller.close()
            },
          }),
          execution: { success: true, output: { content: 'ok' } },
        })
      }

      const response = await executeProviderRequest('openai', {
        model: 'test-model',
        workspaceId: 'ws-1',
        userId: 'user-1',
        stream,
        messages,
      })

      if (stream) {
        expect(await new Response((response as StreamingExecution).stream).text()).toBe('ok')
      } else {
        expect(response).toMatchObject({ content: 'ok' })
      }
      expect(mockFilterModelSafeWorkspaceFileAttachments).toHaveBeenCalledWith(
        [...safeFiles, unsafe],
        { workspaceId: 'ws-1', actorUserId: 'user-1' }
      )
      const sent = mockExecuteRequest.mock.calls[0][0]
      expect(sent.messages[0]).toEqual(messages[0])
      expect(sent.messages[1].content).toContain(
        'Attachment error: 1 requested file attachment was not provided'
      )
      expect(sent.messages[1].content).toContain('Continue with the available inputs')
      if (includeSafeFile) expect(sent.messages[1].content).toMatch(/^Review files\n\n/)
      expect(sent.messages[1].files ?? []).toEqual(safeFiles)
      expect(JSON.stringify(sent)).not.toContain('private-')
      expect(mockAttachLargeFileRemoteUrls.mock.calls[0][0]).toBe(sent)
      expect(mockUploadLargeFilesToProvider.mock.calls[0][0]).toBe(sent)
      expect(messages).toEqual(originalMessages)
    }
  )

  it('fails explicitly when file provenance lookup is unavailable', async () => {
    mockFilterModelSafeWorkspaceFileAttachments.mockRejectedValueOnce(new Error('db unavailable'))

    await expect(
      executeProviderRequest('openai', {
        model: 'test-model',
        workspaceId: 'ws-1',
        messages: [
          {
            role: 'user',
            content: 'Review the file',
            files: [
              {
                id: 'wf-file',
                name: 'file.txt',
                url: '/file',
                size: 10,
                type: 'text/plain',
                key: 'workspace/ws-1/file.txt',
              },
            ],
          },
        ],
      })
    ).rejects.toThrow('File attachments could not be verified for model use')

    expect(mockAttachLargeFileRemoteUrls).not.toHaveBeenCalled()
    expect(mockUploadLargeFilesToProvider).not.toHaveBeenCalled()
    expect(mockExecuteRequest).not.toHaveBeenCalled()
  })

  it('preserves provider-generated JSON arguments and attachment metadata byte-for-byte', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'TOKEN', plaintext: 'TOKEN', encryptedValue: 'ciphertext' },
    ])
    registry.recordResolved('TOKEN', 'TOKEN')

    await executeProviderRequest(
      'openai',
      {
        model: 'test-model',
        messages: [
          {
            role: 'assistant',
            content: 'TOKEN',
            function_call: {
              name: 'legacy-safe',
              arguments: JSON.stringify({ value: 'TOKEN' }),
            },
            tool_calls: [
              {
                id: 'call-safe',
                type: 'function',
                function: {
                  name: 'tool-safe',
                  arguments: JSON.stringify({ value: 'TOKEN' }),
                },
              },
            ],
            files: [
              {
                id: 'file-safe',
                name: 'TOKEN.txt',
                url: '/file',
                size: 4,
                type: 'text/plain',
                key: 'file-key',
                context: 'Context TOKEN',
              },
            ],
          },
        ],
      },
      { resolvedSecretTraceRegistry: registry }
    )

    const sent = mockExecuteRequest.mock.calls.at(-1)?.[0]
    expect(sent.messages[0]).toMatchObject({
      content: 'TOKEN',
      function_call: { arguments: JSON.stringify({ value: 'TOKEN' }) },
      tool_calls: [
        {
          function: { arguments: JSON.stringify({ value: 'TOKEN' }) },
        },
      ],
      files: [
        {
          name: 'TOKEN.txt',
          context: 'Context TOKEN',
        },
      ],
    })
    expect(sent.messages[0].function_call.arguments).toBe(JSON.stringify({ value: 'TOKEN' }))
    expect(sent.messages[0].tool_calls[0].function.arguments).toBe(
      JSON.stringify({ value: 'TOKEN' })
    )
  })

  it.each(['123', 'true'])(
    'never infers provenance from low-entropy values in provider protocol fields (%s)',
    async (secret) => {
      const registry = new ResolvedSecretTraceRegistry([
        { name: 'TOKEN', plaintext: secret, encryptedValue: 'ciphertext' },
      ])
      registry.recordResolved('TOKEN', secret)
      const converted = secret === '123' ? 123 : true

      await executeProviderRequest(
        'openai',
        {
          model: 'test-model',
          messages: [
            {
              role: 'assistant',
              name: 'assistant-safe',
              content: secret,
              function_call: {
                name: 'legacy-safe',
                arguments: JSON.stringify({ value: secret, converted }),
              },
              tool_calls: [
                {
                  id: secret,
                  type: 'function',
                  function: {
                    name: 'tool-safe',
                    arguments: JSON.stringify({ value: secret, converted }),
                  },
                },
              ],
              tool_call_id: secret,
              files: [
                {
                  id: secret,
                  name: `${secret}.txt`,
                  url: `https://files.example/${secret}`,
                  size: 4,
                  type: secret,
                  key: secret,
                  context: `Context ${secret}`,
                  providerFileId: secret,
                  providerFileUri: `provider://${secret}`,
                  remoteUrl: `https://remote.example/${secret}`,
                },
              ],
            },
          ],
          tools: [
            {
              id: 'safe_tool',
              name: 'Safe Tool',
              description: `Description ${secret}`,
              params: { runtimeControl: secret },
              parameters: {
                type: 'object',
                properties: {
                  value: {
                    type: 'string',
                    title: `Title ${secret}`,
                    description: `Field ${secret}`,
                    enum: ['public'],
                  },
                },
                required: ['value'],
              },
            },
            {
              id: 'unsafe_schema_tool',
              name: 'Unsafe schema tool',
              description: 'Unsafe schema',
              params: {},
              parameters: {
                type: 'object',
                properties: { [secret]: { type: 'string' } },
                required: [secret],
              },
            },
            {
              id: 'unsafe_name_tool',
              name: secret,
              description: 'Unsafe name',
              params: {},
              parameters: { type: 'object', properties: {}, required: [] },
            },
          ],
          responseFormat: {
            name: secret,
            schema: {
              type: 'object',
              properties: {
                value: {
                  type: 'string',
                  description: `Result ${secret}`,
                  enum: ['public'],
                },
              },
              required: ['value'],
            },
          },
        },
        { resolvedSecretTraceRegistry: registry }
      )

      const sent = mockExecuteRequest.mock.calls.at(-1)?.[0]
      expect(sent.messages[0]).toMatchObject({
        role: 'assistant',
        name: 'assistant-safe',
        content: secret,
        function_call: {
          name: 'legacy-safe',
        },
        tool_calls: [
          {
            id: secret,
            function: {
              name: 'tool-safe',
            },
          },
        ],
        tool_call_id: secret,
      })
      expect(JSON.parse(sent.messages[0].function_call.arguments)).toEqual({
        value: secret,
        converted,
      })
      expect(JSON.parse(sent.messages[0].tool_calls[0].function.arguments)).toEqual({
        value: secret,
        converted,
      })
      expect(sent.messages[0].files[0]).toEqual({
        id: secret,
        name: `${secret}.txt`,
        url: `https://files.example/${secret}`,
        size: 4,
        type: secret,
        key: secret,
        context: `Context ${secret}`,
        providerFileId: secret,
        providerFileUri: `provider://${secret}`,
        remoteUrl: `https://remote.example/${secret}`,
      })
      expect(sent.tools).toHaveLength(3)
      expect(sent.tools[0]).toMatchObject({
        id: 'safe_tool',
        name: 'Safe Tool',
        description: `Description ${secret}`,
        params: { runtimeControl: secret },
        parameters: {
          properties: {
            value: {
              title: `Title ${secret}`,
              description: `Field ${secret}`,
              enum: ['public'],
            },
          },
          required: ['value'],
        },
      })
      expect(sent.responseFormat.name).toBe(secret)
      expect(sent.responseFormat).toMatchObject({
        schema: {
          properties: {
            value: {
              description: `Result ${secret}`,
              enum: ['public'],
            },
          },
          required: ['value'],
        },
      })
    }
  )

  it.each(ARBITRARY_SCHEMA_CONTROL_KEYS)(
    'preserves caller-prepared %s schema controls without plaintext inference',
    async (controlKey) => {
      const secret = `schema-control-secret-${controlKey}`
      const registry = new ResolvedSecretTraceRegistry([
        { name: 'TOKEN', plaintext: secret, encryptedValue: 'ciphertext' },
      ])
      registry.recordResolved('TOKEN', secret)
      const unsafeSchema = {
        type: 'object',
        properties: {},
        [controlKey]: secret,
      }

      await executeProviderRequest(
        'openai',
        {
          model: 'test-model',
          tools: [
            {
              id: 'unsafe_tool',
              name: 'Unsafe tool',
              description: 'Unsafe schema control',
              params: {},
              parameters: unsafeSchema,
            },
            {
              id: 'safe_tool',
              name: 'Safe tool',
              description: 'Safe schema',
              params: {},
              parameters: { type: 'object', properties: {} },
            },
          ],
        },
        { resolvedSecretTraceRegistry: registry }
      )

      expect(mockExecuteRequest.mock.calls.at(-1)?.[0].tools).toEqual([
        expect.objectContaining({ id: 'unsafe_tool', parameters: unsafeSchema }),
        expect.objectContaining({ id: 'safe_tool' }),
      ])

      mockExecuteRequest.mockClear()
      await executeProviderRequest(
        'openai',
        {
          model: 'test-model',
          messages: [{ role: 'user', content: 'Continue safely' }],
          responseFormat: { name: 'unsafe_response', schema: unsafeSchema },
        },
        { resolvedSecretTraceRegistry: registry }
      )
      expect(mockExecuteRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: [{ role: 'user', content: 'Continue safely' }],
          responseFormat: { name: 'unsafe_response', schema: unsafeSchema },
        })
      )
      expect(JSON.stringify(mockExecuteRequest.mock.calls.at(-1)?.[0])).toContain(secret)
    }
  )

  it.each([
    ['string', { type: 'string' }],
    ['true', { type: 'object', nullable: true }],
  ])(
    'preserves validated schema controls when they equal active secret bytes (%s)',
    async (secret, schema) => {
      const registry = new ResolvedSecretTraceRegistry([
        { name: 'TOKEN', plaintext: secret, encryptedValue: 'ciphertext' },
      ])
      registry.recordResolved('TOKEN', secret)

      await executeProviderRequest(
        'openai',
        {
          model: 'test-model',
          tools: [
            {
              id: 'canonical_tool',
              name: 'Canonical tool',
              description: 'Canonical control',
              params: {},
              parameters: schema,
            },
            {
              id: 'safe_tool',
              name: 'Safe tool',
              description: 'Safe schema',
              params: {},
              parameters: { type: 'object', properties: {} },
            },
          ],
        },
        { resolvedSecretTraceRegistry: registry }
      )

      expect(mockExecuteRequest.mock.calls.at(-1)?.[0].tools).toEqual([
        expect.objectContaining({ id: 'canonical_tool', parameters: schema }),
        expect.objectContaining({ id: 'safe_tool' }),
      ])

      mockExecuteRequest.mockClear()
      await executeProviderRequest(
        'openai',
        {
          model: 'test-model',
          responseFormat: { name: 'canonical_response', schema },
        },
        { resolvedSecretTraceRegistry: registry }
      )
      expect(mockExecuteRequest.mock.calls.at(-1)?.[0].responseFormat?.schema).toEqual(schema)
    }
  )

  it('forwards safe canonical schema controls byte-for-byte', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'TOKEN', plaintext: 'unrelated-secret', encryptedValue: 'ciphertext' },
    ])
    const schema = {
      type: ['object', 'null'],
      nullable: true,
      readOnly: false,
      properties: { value: { type: 'string' } },
    }

    await executeProviderRequest(
      'openai',
      {
        model: 'test-model',
        responseFormat: { name: 'safe_response', schema },
      },
      { resolvedSecretTraceRegistry: registry }
    )

    expect(mockExecuteRequest.mock.calls.at(-1)?.[0].responseFormat?.schema).toEqual(schema)
  })

  it.each(['123', 'true'])(
    'preserves a response schema whose semantic value equals an active secret (%s)',
    async (secret) => {
      const registry = new ResolvedSecretTraceRegistry([
        { name: 'TOKEN', plaintext: secret, encryptedValue: 'ciphertext' },
      ])
      registry.recordResolved('TOKEN', secret)
      const semanticValue = secret === '123' ? 123 : true

      await executeProviderRequest(
        'openai',
        {
          model: 'test-model',
          messages: [{ role: 'user', content: 'Continue safely' }],
          responseFormat: {
            name: 'safe_response',
            schema: { type: 'object', properties: {}, enum: [semanticValue] },
          },
        },
        { resolvedSecretTraceRegistry: registry }
      )
      expect(mockExecuteRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: [{ role: 'user', content: 'Continue safely' }],
          responseFormat: {
            name: 'safe_response',
            schema: { type: 'object', properties: {}, enum: [semanticValue] },
          },
        })
      )
      expect(mockExecuteRequest.mock.calls.at(-1)?.[0].systemPrompt).toBeUndefined()
    }
  )

  it('does not make provider execution depend on registry completeness', async () => {
    const incomplete = new ResolvedSecretTraceRegistry()
    incomplete.markIncomplete('unspecified')

    await executeProviderRequest(
      'anthropic',
      { model: 'test-model', messages: [{ role: 'user', content: 'possibly secret' }] },
      { resolvedSecretTraceRegistry: incomplete }
    )
    await executeProviderRequest(
      'anthropic',
      { model: 'test-model', messages: [{ role: 'user', content: 'possibly secret' }] },
      {}
    )
    expect(mockExecuteRequest).toHaveBeenCalledTimes(2)
  })
})

/**
 * `reasoningEffort`, `verbosity`, and `thinkingLevel` can be bound to a variable or block
 * reference in the agent block, so by the time they reach the provider they hold whatever
 * that reference resolved to rather than a value picked from a list.
 */
describe('executeProviderRequest — model level normalization', () => {
  beforeEach(() => {
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'sk-rotating', isBYOK: false })
    mockExecuteRequest.mockResolvedValue({
      content: 'hi',
      model: 'gpt-5',
      tokens: { input: 1, output: 1, total: 2 },
    } as ProviderResponse)
  })

  const sentRequest = () => mockExecuteRequest.mock.calls[0][0] as Record<string, unknown>

  it('trims and lower-cases levels a reference resolved to', async () => {
    await executeProviderRequest('openai', {
      model: 'gpt-5',
      workspaceId: 'ws-1',
      reasoningEffort: ' High ',
      verbosity: 'LOW',
    })

    expect(sentRequest().reasoningEffort).toBe('high')
    expect(sentRequest().verbosity).toBe('low')
  })

  it('trims and lower-cases a thinking level a reference resolved to', async () => {
    await executeProviderRequest('anthropic', {
      model: 'claude-sonnet-5',
      workspaceId: 'ws-1',
      thinkingLevel: ' High ',
    })

    expect(sentRequest().thinkingLevel).toBe('high')
  })

  it('treats a level that resolved to nothing as unset rather than an empty string', async () => {
    await executeProviderRequest('openai', {
      model: 'gpt-5',
      workspaceId: 'ws-1',
      reasoningEffort: '',
      verbosity: '   ',
    })

    expect(sentRequest().reasoningEffort).toBeUndefined()
    expect(sentRequest().verbosity).toBeUndefined()
  })

  /**
   * Providers treat an explicit `'none'` as "thinking off" and an absent value as "send
   * nothing", so a reference that resolved to nothing must land on the latter.
   */
  it('treats a thinking level that resolved to nothing as unset, not as none', async () => {
    await executeProviderRequest('anthropic', {
      model: 'claude-sonnet-5',
      workspaceId: 'ws-1',
      thinkingLevel: '  ',
    })

    expect(sentRequest().thinkingLevel).toBeUndefined()
  })

  it('preserves an explicit none thinking level', async () => {
    await executeProviderRequest('anthropic', {
      model: 'claude-sonnet-5',
      workspaceId: 'ws-1',
      thinkingLevel: 'none',
    })

    expect(sentRequest().thinkingLevel).toBe('none')
  })

  it('keeps the reasoning effort a Grok model declares', async () => {
    await executeProviderRequest('xai', {
      model: 'grok-4.6',
      workspaceId: 'ws-1',
      reasoningEffort: 'xhigh',
    })

    expect(sentRequest().reasoningEffort).toBe('xhigh')
  })

  it('drops the reasoning effort for a Grok model that rejects the parameter', async () => {
    await executeProviderRequest('xai', {
      model: 'grok-4.20-0309-reasoning',
      workspaceId: 'ws-1',
      reasoningEffort: 'high',
    })

    expect(sentRequest().reasoningEffort).toBeUndefined()
  })

  /**
   * Sim's per-model level lists drive the pickers and can lag a provider that has started
   * accepting a new level, so an unrecognized level is forwarded rather than dropped: the
   * provider answers with an error naming the values it accepts, instead of Sim silently
   * substituting the model default and quietly corrupting a sweep.
   */
  it('forwards a level the model does not declare so the provider reports it', async () => {
    await executeProviderRequest('openai', {
      model: 'gpt-5',
      workspaceId: 'ws-1',
      reasoningEffort: 'xhigh',
    })

    expect(sentRequest().reasoningEffort).toBe('xhigh')
  })

  it('still drops levels the resolved model does not support', async () => {
    await executeProviderRequest('anthropic', {
      model: 'claude-opus-4-6',
      workspaceId: 'ws-1',
      reasoningEffort: 'high',
      verbosity: 'high',
    })

    expect(sentRequest().reasoningEffort).toBeUndefined()
    expect(sentRequest().verbosity).toBeUndefined()
  })

  /**
   * A model the catalogue has never seen is unknown, not known-incapable — which is exactly
   * how a newly released model arrives through a reference before Sim catalogues it. The
   * provider decides, rather than the level being discarded on a stale list.
   */
  it('forwards levels for a model absent from the catalogue', async () => {
    await executeProviderRequest('openai', {
      model: 'gpt-6-unreleased',
      workspaceId: 'ws-1',
      reasoningEffort: 'high',
    })

    expect(sentRequest().reasoningEffort).toBe('high')
  })

  it.each([
    ['azure-openai', 'azure/MyDeployment'],
    ['azure-anthropic', 'azure-anthropic/MyDeployment'],
    ['bedrock', 'bedrock/custom-inference-profile'],
    ['vertex', 'vertex/custom-gemini'],
  ])('preserves tuning levels for a custom %s deployment', async (provider, model) => {
    await executeProviderRequest(provider, {
      model,
      workspaceId: 'ws-1',
      reasoningEffort: 'high',
      verbosity: 'low',
      thinkingLevel: 'high',
      temperature: 0.7,
    })

    expect(sentRequest()).toMatchObject({
      model,
      reasoningEffort: 'high',
      verbosity: 'low',
      thinkingLevel: 'high',
      temperature: 0.7,
    })
  })

  it("keeps the level a Vercel AI Gateway model's upstream catalogue model takes", async () => {
    await executeProviderRequest('vercel-ai-gateway', {
      model: 'vercel-ai-gateway/google/gemini-3.6-flash',
      workspaceId: 'ws-1',
      thinkingLevel: 'minimal',
      reasoningEffort: 'high',
    })

    expect(sentRequest().thinkingLevel).toBe('minimal')
    expect(sentRequest().reasoningEffort).toBeUndefined()
  })

  it('still drops levels for a dynamic-provider model that does not take them', async () => {
    await executeProviderRequest('ollama', {
      model: 'ollama/llama3',
      workspaceId: 'ws-1',
      reasoningEffort: 'high',
    })

    expect(sentRequest().reasoningEffort).toBeUndefined()
  })
})

describe('native evaluation provider boundary', () => {
  beforeEach(() => {
    envFlagsMockFns.getCostMultiplier.mockReturnValue(2)
    mockExecuteRequest.mockResolvedValue({
      content: '{"passed":true}',
      model: 'jev-1.13.0',
      answers: { passed: true },
      tokens: { input: 100, output: 10, total: 110 },
    })
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'resolved-typesafe-key', isBYOK: true })
  })

  it.each([
    ['typesafe', { model: 'jev-1.13.0', messages: [{ role: 'user', content: 'Chat' }] }],
    ['openai', { model: 'gpt-4o', evaluation: { state: 'Test', questions: {} } }],
  ] satisfies Array<[string, ProviderRequest]>)(
    'rejects a mismatched %s request modality',
    async (provider, request) => {
      await expect(executeProviderRequest(provider, request)).rejects.toThrow(
        'same evaluation or chat modality'
      )
      expect(mockExecuteRequest).not.toHaveBeenCalled()
    }
  )

  it('refuses a decision whose file holds a secret, instead of answering without it', async () => {
    const photo = {
      id: 'wf-photo',
      name: 'photo.png',
      url: '/photo',
      size: 8,
      type: 'image/png',
      key: 'workspace/ws-1/photo.png',
      base64: 'iVBORw0KGgo=',
    }
    mockFilterModelSafeWorkspaceFileAttachments.mockResolvedValueOnce([])
    await expect(
      executeProviderRequest('google', {
        model: 'gemini-decision-2',
        workspaceId: 'ws-1',
        evaluation: { state: 'Delivered', questions: {}, files: [photo] },
      })
    ).rejects.toThrow('File "photo.png" could not be verified for model use')
    expect(mockFilterModelSafeWorkspaceFileAttachments).toHaveBeenCalledWith([photo], {
      workspaceId: 'ws-1',
    })
    expect(mockExecuteRequest).not.toHaveBeenCalled()
  })

  it('resolves BYOK credentials and keeps evaluation answers without charging Sim credits', async () => {
    const evaluation = {
      state: 'Task complete',
      questions: { passed: { type: 'noul', instructions: 'Passed?' } },
    }
    const result = await executeProviderRequest('typesafe', {
      model: 'jev-1.13.0',
      apiKey: 'test-key',
      workspaceId: 'test-workspace',
      evaluation,
    })
    expect(mockExecuteRequest).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: 'resolved-typesafe-key', evaluation })
    )
    expect(result).toMatchObject({
      answers: { passed: true },
      tokens: { total: 110 },
      cost: { input: 0, output: 0, total: 0 },
    })
  })

  it.each(['jev-latest', 'jev-1.13.0'])(
    'bills hosted %s using the registered model price and shared multiplier once',
    async (model) => {
      mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'hosted-typesafe-key', isBYOK: false })
      const result = await executeProviderRequest('typesafe', {
        model,
        workspaceId: 'test-workspace',
        evaluation: {
          state: 'Task complete',
          questions: { passed: { type: 'noul', instructions: 'Passed?' } },
        },
      })
      expect(mockExecuteRequest).toHaveBeenCalledWith(
        expect.objectContaining({ apiKey: 'hosted-typesafe-key', isBYOK: false })
      )
      expect(result).toMatchObject({
        model: 'jev-1.13.0',
        cost: { input: 0.0000084, output: 0, total: 0.0000084 },
      })
    }
  )

  it.each([
    ['jev-latest', 'jev-1.14.0'],
    ['jev-preview', 'jev-1.16.0'],
    ['jev-latest', 'jev-99.0.0'],
  ])('bills hosted %s when TypeSafe answers with %s', async (alias, version) => {
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'hosted-typesafe-key', isBYOK: false })
    mockExecuteRequest.mockResolvedValue({
      content: '{}',
      model: version,
      tokens: { input: 100, output: 10, total: 110 },
      cost: { input: 0.0000042, output: 0, total: 0.0000042 },
    })
    const result = await executeProviderRequest('typesafe', {
      model: alias,
      workspaceId: 'test-workspace',
      evaluation: {
        state: 'Task complete',
        questions: { passed: { type: 'noul', instructions: 'Passed?' } },
      },
    })
    expect(result).toMatchObject({
      model: version,
      cost: { input: 0.0000084, output: 0, total: 0.0000084 },
    })
  })

  it('does not bill a Vertex run that returns the hosted Gemini id', async () => {
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'caller-access-token', isBYOK: false })
    mockExecuteRequest.mockResolvedValue({
      content: 'Done',
      model: 'gemini-3.8-flash',
      tokens: { input: 100, output: 10, total: 110 },
      cost: { input: 0.000075, output: 0.0000375, total: 0.0001125 },
    })
    const result = await executeProviderRequest('vertex', {
      model: 'vertex/gemini-3.8-flash',
      workspaceId: 'test-workspace',
      messages: [{ role: 'user', content: 'Chat' }],
    })
    expect(result).toMatchObject({ cost: { input: 0, output: 0, total: 0 } })
  })

  it.each([false, true])('applies Jev streaming billing consistently, BYOK=%s', async (isBYOK) => {
    mockGetApiKeyWithBYOK.mockResolvedValue({ apiKey: 'resolved-typesafe-key', isBYOK })
    const streaming: StreamingExecution = {
      stream: new ReadableStream(),
      execution: {
        success: true,
        output: {
          content: '{"passed":{"type":"noul","noul":0.9}}',
          answers: { passed: { type: 'noul', noul: 0.9 } },
          model: 'jev-1.13.0',
          tokens: { input: 100, output: 10, total: 110 },
          cost: { input: 0.0000042, output: 0, total: 0.0000042 },
        },
        logs: [],
      },
    }
    mockExecuteRequest.mockResolvedValue(streaming)
    await executeProviderRequest('typesafe', {
      model: 'jev-latest',
      workspaceId: 'test-workspace',
      stream: true,
      evaluation: {
        state: 'Task complete',
        questions: { passed: { type: 'noul', instructions: 'Passed?' } },
      },
    })
    expect(streaming.execution.output.cost).toMatchObject({
      input: isBYOK ? 0 : 0.0000084,
      output: 0,
      total: isBYOK ? 0 : 0.0000084,
    })
  })
})
