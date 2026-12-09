import { resetEnvMock, setEnv } from '@sim/testing'
import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { openaiMock, openaiMockFns } from '@sim/testing/mocks/openai.mock'
import { providersMock } from '@sim/testing/mocks/providers.mock'
import { providersAttachmentsMock } from '@sim/testing/mocks/providers-attachments.mock'
import {
  providersConversationHistoryMock,
  providersConversationHistoryMockFns,
} from '@sim/testing/mocks/providers-conversation-history.mock'
import { providersModelsMock } from '@sim/testing/mocks/providers-models.mock'
import { providersTraceEnrichmentMock } from '@sim/testing/mocks/providers-trace-enrichment.mock'
import { providersUtilsMock, providersUtilsMockFns } from '@sim/testing/mocks/providers-utils.mock'
import { toolsMock, toolsMockFns } from '@sim/testing/mocks/tools.mock'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('openai', () => openaiMock)

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

vi.mock('@/tools', () => toolsMock)

vi.mock('@/providers', () => providersMock)

vi.mock('@/providers/conversation-history', () => providersConversationHistoryMock)

beforeAll(() => {
  setEnv({ LITELLM_BASE_URL: 'http://litellm.test', LITELLM_API_KEY: '' })
})

afterAll(resetEnvMock)

vi.mock('@/stores/providers', () => ({
  useProvidersStore: { getState: () => ({ setProviderModels: vi.fn() }) },
}))

vi.mock('@/providers/models', () => providersModelsMock)

vi.mock('@/providers/attachments', () => providersAttachmentsMock)

vi.mock('@/providers/trace-enrichment', () => providersTraceEnrichmentMock)

vi.mock('@/providers/utils', () => providersUtilsMock)

import { clearProviderClientCacheForTests } from '@/providers/client-cache'
import { litellmProvider } from '@/providers/litellm'
import type { AgentStreamEvent } from '@/providers/stream-events'
import { ProviderError } from '@/providers/types'

const mockCreate = openaiMockFns.mockChatCompletionsCreate
const mockRecordUsage = providersConversationHistoryMockFns.mockRecordProviderConversationUsage

const mockExecuteTool = toolsMockFns.mockExecuteTool
providersUtilsMockFns.mockPrepareToolsWithUsageControl.mockImplementation((tools) => ({
  tools,
  toolChoice: 'auto',
  forcedTools: [],
  hasFilteredTools: false,
}))
providersUtilsMockFns.mockEnforceStrictSchema.mockImplementation((schema) => ({
  ...schema,
  additionalProperties: false,
}))

interface ChatOptions {
  content?: string | null
  toolCalls?: Array<{ id: string; function: { name: string; arguments: string } }>
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
  reasoning_content?: string
}

function chat({
  content = null,
  toolCalls,
  usage,
  reasoning_content: reasoningContent,
}: ChatOptions = {}) {
  return {
    choices: [
      {
        message: {
          content,
          tool_calls: toolCalls,
          ...(reasoningContent !== undefined ? { reasoning_content: reasoningContent } : {}),
        },
        finish_reason: toolCalls ? 'tool_calls' : 'stop',
      },
    ],
    usage: usage ?? { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
  }
}

function tool(name: string) {
  return { id: name, name, description: 'd', parameters: {} }
}

function run(request: Record<string, unknown>) {
  return litellmProvider.executeRequest!({
    model: 'litellm/llama-3',
    messages: [{ role: 'user', content: 'Hi' }],
    ...request,
  } as never) as Promise<any>
}

const firstPayload = () => mockCreate.mock.calls[0][0]
const lastPayload = () => mockCreate.mock.calls.at(-1)![0]

async function readAgentEvents(stream: ReadableStream<AgentStreamEvent>) {
  const events: AgentStreamEvent[] = []
  const reader = stream.getReader()
  while (true) {
    const { done, value } = await reader.read()
    if (done) return events
    events.push(value)
  }
}

describe('litellmProvider.executeRequest', () => {
  beforeEach(() => {
    mockCreate.mockResolvedValue(chat({ content: 'hello' }))
    mockExecuteTool.mockResolvedValue({ success: true, output: { ok: true } })
  })

  it('preserves a custom proxy model name when stripping an uppercase namespace', async () => {
    await run({ model: 'LITELLM/Org/CustomModel' })
    expect(firstPayload().model).toBe('Org/CustomModel')
  })

  it('assembles messages, strips the model prefix, and maps params', async () => {
    const result = await run({
      systemPrompt: 'You are helpful.',
      context: 'Some context',
      temperature: 0.5,
      maxTokens: 256,
    })

    const payload = firstPayload()
    expect(payload.model).toBe('llama-3')
    expect(payload.messages).toEqual([
      { role: 'system', content: 'You are helpful.' },
      { role: 'user', content: 'Some context' },
      { role: 'user', content: 'Hi' },
    ])
    expect(payload.temperature).toBe(0.5)
    expect(payload.max_completion_tokens).toBe(256)
    expect(result.content).toBe('hello')
    expect(result.tokens).toEqual({ input: 5, output: 3, cacheRead: 0, total: 8 })
  })

  it('forwards reasoning_effort only when set to a non-default value', async () => {
    await run({ reasoningEffort: 'high' })
    expect(firstPayload().reasoning_effort).toBe('high')

    mockCreate.mockClear()
    await run({ reasoningEffort: 'auto' })
    expect(firstPayload().reasoning_effort).toBeUndefined()

    mockCreate.mockClear()
    await run({})
    expect(firstPayload().reasoning_effort).toBeUndefined()
  })

  it('sanitizes the schema for strict response_format and passes it through otherwise', async () => {
    await run({ responseFormat: { name: 'r', schema: { type: 'object', properties: {} } } })
    let rf = firstPayload().response_format
    expect(rf.type).toBe('json_schema')
    expect(rf.json_schema.strict).toBe(true)
    expect(rf.json_schema.schema.additionalProperties).toBe(false)

    mockCreate.mockClear()
    await run({
      responseFormat: { name: 'r', schema: { type: 'object', properties: {} }, strict: false },
    })
    rf = firstPayload().response_format
    expect(rf.json_schema.strict).toBe(false)
    expect(rf.json_schema.schema.additionalProperties).toBeUndefined()
  })

  it('defers response_format past the tool loop and keeps tools on the final call', async () => {
    mockCreate
      .mockResolvedValueOnce(
        chat({ toolCalls: [{ id: 'c1', function: { name: 'known', arguments: '{"q":1}' } }] })
      )
      .mockResolvedValueOnce(chat({ content: 'mid' }))
      .mockResolvedValueOnce(chat({ content: '{"answer":1}' }))

    const result = await run({
      tools: [tool('known')],
      reasoningEffort: 'high',
      responseFormat: { name: 'r', schema: { type: 'object', properties: {} } },
    })

    expect(firstPayload().response_format).toBeUndefined()
    expect(firstPayload().tools).toBeDefined()

    const final = lastPayload()
    expect(final.response_format.type).toBe('json_schema')
    expect(final.tools).toBeDefined()
    expect(final.tool_choice).toBe('none')
    expect(final.parallel_tool_calls).toBe(false)
    expect(final.reasoning_effort).toBe('high')
    expect(result.content).toBe('{"answer":1}')
  })

  it('uses one distinct non-streaming extraction call for deferred response_format', async () => {
    mockCreate
      .mockResolvedValueOnce(
        chat({ toolCalls: [{ id: 'c1', function: { name: 'known', arguments: '{}' } }] })
      )
      .mockResolvedValueOnce(chat({ content: 'mid' }))
      .mockResolvedValueOnce(chat({ content: '{"answer":1}' }))

    const result = await run({
      stream: true,
      tools: [tool('known')],
      responseFormat: { name: 'r', schema: { type: 'object', properties: {} } },
    })

    const final = lastPayload()
    expect(mockCreate).toHaveBeenCalledTimes(3)
    expect(final.stream).toBeUndefined()
    expect(final.response_format.type).toBe('json_schema')
    expect(final.tools).toBeDefined()
    expect(final.tool_choice).toBe('none')
    expect(final.parallel_tool_calls).toBe(false)
    expect(result.execution.isStreaming).toBe(true)
    expect(result.execution.output.content).toBe('{"answer":1}')
    expect(result.execution.output.providerTiming?.iterations).toBe(3)
    expect(
      result.execution.output.providerTiming?.timeSegments?.filter(
        (segment) => segment.type === 'model'
      )
    ).toHaveLength(3)
    await expect(readAgentEvents(result.stream)).resolves.toEqual([
      { type: 'text_delta', text: '{"answer":1}', turn: 'final' },
    ])
  })

  it('projects a normal settled tool-loop answer without regeneration', async () => {
    mockCreate
      .mockResolvedValueOnce(
        chat({ toolCalls: [{ id: 'c1', function: { name: 'known', arguments: '{}' } }] })
      )
      .mockResolvedValueOnce(chat({ content: 'done' }))

    const result = await run({ stream: true, tools: [tool('known')] })

    expect(mockCreate).toHaveBeenCalledTimes(2)
    expect(result.execution.output.content).toBe('done')
    expect(result.execution.output.tokens).toEqual({
      input: 10,
      output: 6,
      cacheRead: 0,
      total: 16,
    })
    expect(result.execution.output.providerTiming?.iterations).toBe(2)
    expect(
      result.execution.output.providerTiming?.timeSegments?.filter(
        (segment) => segment.type === 'model'
      )
    ).toHaveLength(2)
    await expect(readAgentEvents(result.stream)).resolves.toEqual([
      { type: 'text_delta', text: 'done', turn: 'final' },
    ])
  })

  it('threads assistant tool_calls and a named tool response, and reports toolCalls', async () => {
    mockCreate
      .mockResolvedValueOnce(
        chat({ toolCalls: [{ id: 'c1', function: { name: 'known', arguments: '{}' } }] })
      )
      .mockResolvedValueOnce(chat({ content: 'done' }))
    mockExecuteTool.mockResolvedValue({ success: true, output: { temp: 72 } })

    const result = await run({ tools: [tool('known')] })

    const followupMessages = mockCreate.mock.calls[1][0].messages
    expect(followupMessages).toContainEqual({
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'known', arguments: '{}' } }],
    })
    expect(followupMessages).toContainEqual({
      role: 'tool',
      tool_call_id: 'c1',
      name: 'known',
      content: JSON.stringify({ temp: 72 }),
    })
    expect(result.toolCalls).toHaveLength(1)
    expect(result.content).toBe('done')
  })

  it('replays LiteLLM assistant content and emitted reasoning on the second request', async () => {
    mockCreate
      .mockResolvedValueOnce(
        chat({
          content: 'I will use the tool.',
          toolCalls: [{ id: 'c1', function: { name: 'known', arguments: '{}' } }],
          reasoning_content: 'Normalized reasoning.',
        })
      )
      .mockResolvedValueOnce(chat({ content: 'done' }))

    await run({ tools: [tool('known')] })

    const assistant = mockCreate.mock.calls[1][0].messages.find(
      (message: { role: string }) => message.role === 'assistant'
    )
    expect(assistant).toEqual({
      role: 'assistant',
      content: 'I will use the tool.',
      reasoning_content: 'Normalized reasoning.',
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'known', arguments: '{}' } }],
    })
  })

  it('emits a structured response when the requested tool is unavailable', async () => {
    mockCreate
      .mockResolvedValueOnce(
        chat({ toolCalls: [{ id: 'cX', function: { name: 'ghost', arguments: '{}' } }] })
      )
      .mockResolvedValueOnce(chat({ content: 'recovered' }))

    await run({ tools: [tool('known')] })

    expect(mockExecuteTool).not.toHaveBeenCalled()
    const followupMessages = mockCreate.mock.calls[1][0].messages
    const toolMsg = followupMessages.find((m: any) => m.role === 'tool' && m.tool_call_id === 'cX')
    expect(toolMsg).toBeDefined()
    expect(toolMsg.content).toContain('not available')
  })

  it('rejects empty tool arguments without executing the tool', async () => {
    mockCreate
      .mockResolvedValueOnce(
        chat({ toolCalls: [{ id: 'c1', function: { name: 'ping', arguments: '' } }] })
      )
      .mockResolvedValueOnce(chat({ content: 'pong' }))

    await run({ tools: [tool('ping')] })

    expect(mockExecuteTool).not.toHaveBeenCalled()
    const toolMsg = mockCreate.mock.calls[1][0].messages.find((m: any) => m.role === 'tool')
    expect(toolMsg.content).toContain('"error":true')
  })

  it('stops the tool loop at MAX_TOOL_ITERATIONS', async () => {
    mockCreate.mockResolvedValue(
      chat({ toolCalls: [{ id: 'c1', function: { name: 'known', arguments: '{}' } }] })
    )

    await run({ tools: [tool('known')] })

    expect(mockCreate).toHaveBeenCalledTimes(1 + 20 + 1)
    expect(mockExecuteTool).toHaveBeenCalledTimes(20)
    expect(lastPayload().tools).toBeUndefined()
    expect(lastPayload().tool_choice).toBeUndefined()
  })

  it('records usage for the capped turn whose tool calls are never executed', async () => {
    mockCreate.mockImplementation((payload) =>
      Promise.resolve(
        payload.tools
          ? chat({ toolCalls: [{ id: 'c1', function: { name: 'known', arguments: '{}' } }] })
          : chat({ content: 'Tool limit reached' })
      )
    )

    await run({ tools: [tool('known')] })

    expect(mockRecordUsage).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      input: 5,
      output: 3,
      cacheRead: 0,
    })
  })

  it('uses an already-versioned base URL once', async () => {
    clearProviderClientCacheForTests()
    setEnv({ LITELLM_BASE_URL: 'http://litellm.test/v1/' })
    try {
      await run({})
    } finally {
      setEnv({ LITELLM_BASE_URL: 'http://litellm.test' })
    }

    const [options] = (openaiMockFns.mockOpenAI.mock.calls.at(-1) ?? []) as unknown[]
    expect(options).toMatchObject({ baseURL: 'http://litellm.test/v1' })
  })

  it('returns a streaming execution when streaming without active tools', async () => {
    mockCreate.mockResolvedValueOnce((async function* () {})())
    const result = await run({ stream: true })

    expect(firstPayload().stream).toBe(true)
    expect(firstPayload().stream_options).toEqual({ include_usage: true })
    expect(result.stream).toBeInstanceOf(ReadableStream)
    expect(result.execution.isStreaming).toBe(true)
  })

  it('wraps API errors in a ProviderError using the error envelope message', async () => {
    mockCreate.mockRejectedValue({
      error: { message: 'rate limited', type: 'rate_limit_error', code: '429' },
    })

    await expect(run({})).rejects.toBeInstanceOf(ProviderError)
    await expect(run({})).rejects.toThrow('rate limited')
  })
})

describe('litellmProvider with a stored workspace endpoint', () => {
  const pinnedFetch = vi.fn()
  const STORED_ENDPOINT = 'https://litellm.example.com'
  const lastClientOptions = () =>
    (openaiMockFns.mockOpenAI.mock.lastCall as unknown[] | undefined)?.[0] as
      | Record<string, unknown>
      | undefined

  beforeEach(() => {
    clearProviderClientCacheForTests()
    openaiMockFns.mockOpenAI.mockClear()
    mockCreate.mockReset()
    mockCreate.mockResolvedValue(chat({ content: 'hello' }))
    inputValidationMockFns.mockValidateUrlWithDNS.mockReset()
    inputValidationMockFns.mockCreatePinnedFetch.mockReset()
    inputValidationMockFns.mockCreatePinnedFetch.mockReturnValue(pinnedFetch)
    setEnv({ LITELLM_API_KEY: 'deployment-secret' })
  })

  afterAll(() => setEnv({ LITELLM_API_KEY: '' }))

  it('refuses a stored endpoint that now resolves to a blocked address before any request', async () => {
    inputValidationMockFns.mockValidateUrlWithDNS.mockResolvedValueOnce({
      isValid: false,
      error: 'LiteLLM endpoint resolves to a blocked IP address',
    })

    await expect(run({ byokBaseUrl: STORED_ENDPOINT, apiKey: 'workspace-key' })).rejects.toThrow(
      'Invalid LiteLLM endpoint'
    )

    expect(inputValidationMockFns.mockCreatePinnedFetch).not.toHaveBeenCalled()
    expect(openaiMockFns.mockOpenAI).not.toHaveBeenCalled()
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('connects to the stored endpoint through a fetch pinned to the validated address', async () => {
    inputValidationMockFns.mockValidateUrlWithDNS.mockResolvedValueOnce({
      isValid: true,
      resolvedIP: '203.0.113.10',
      originalHostname: 'litellm.example.com',
    })

    await run({ byokBaseUrl: STORED_ENDPOINT, apiKey: 'workspace-key' })

    expect(inputValidationMockFns.mockCreatePinnedFetch).toHaveBeenCalledWith('203.0.113.10', {
      profile: 'selfHostedService',
    })
    expect(lastClientOptions()).toMatchObject({
      baseURL: 'https://litellm.example.com/v1',
      apiKey: 'workspace-key',
      fetch: pinnedFetch,
    })
  })

  it("never sends the deployment's LiteLLM key to a stored endpoint saved without a key", async () => {
    inputValidationMockFns.mockValidateUrlWithDNS.mockResolvedValueOnce({
      isValid: true,
      resolvedIP: '203.0.113.10',
      originalHostname: 'litellm.example.com',
    })

    await run({ byokBaseUrl: STORED_ENDPOINT })

    expect(lastClientOptions()?.apiKey).toBe('empty')
  })
})
