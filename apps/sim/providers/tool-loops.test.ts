import { cerebrasSdkMock, groqSdkMock } from '@sim/testing/mocks/chat-completions-sdks.mock'
import { openaiMock, openaiMockFns } from '@sim/testing/mocks/openai.mock'
import { providersMock } from '@sim/testing/mocks/providers.mock'
import { toolsMock, toolsMockFns } from '@sim/testing/mocks/tools.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bindConversationRequestContext } from '@/providers/conversation-history'
import type { ProviderConfig, ProviderRequest, ProviderToolConfig } from '@/providers/types'

vi.mock('openai', () => openaiMock)
vi.mock('groq-sdk', () => groqSdkMock)
vi.mock('@cerebras/cerebras_cloud_sdk', () => cerebrasSdkMock)
vi.mock('@/tools', () => toolsMock)
vi.mock('@/providers', () => providersMock)

import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime'
import { azureOpenAIProvider } from '@/providers/azure-openai'
import { basetenProvider } from '@/providers/baseten'
import { bedrockProvider } from '@/providers/bedrock'
import { cerebrasProvider } from '@/providers/cerebras'
import { deepseekProvider } from '@/providers/deepseek'
import { executeGeminiRequest } from '@/providers/gemini/core'
import { groqProvider } from '@/providers/groq'
import { xAIProvider } from '@/providers/xai'

/** High enough that a tool forced forever shows up as extra runs instead of a hang. */
providersMock.MAX_TOOL_ITERATIONS = 6

const mockCreate = openaiMockFns.mockChatCompletionsCreate
const mockSend = vi.fn()
const mockExecuteTool = toolsMockFns.mockExecuteTool

interface ChatPayload {
  tool_choice?: string | { function: { name: string } }
  tools?: unknown[]
  response_format?: { type: string }
  stream?: boolean
  messages: Array<{ role: string; content: string }>
}

/** Tools the fake model picks when it is free to choose; it always obeys a forced choice. */
let modelPicks: string[] = []
let callCount = 0

const RESPONSE_FORMAT = {
  name: 'result',
  schema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
}

function tool(id: string, usageControl: 'auto' | 'force' = 'auto'): ProviderToolConfig {
  return {
    id,
    description: id,
    params: {},
    parameters: { type: 'object', properties: {}, required: [] },
    usageControl,
  }
}

function chatReply(toolName: string | undefined, text: string) {
  const toolCalls = toolName
    ? [
        {
          id: `call-${++callCount}`,
          type: 'function',
          function: { name: toolName, arguments: '{}' },
        },
      ]
    : undefined
  return {
    choices: [
      {
        message: { role: 'assistant', content: toolName ? null : text, tool_calls: toolCalls },
        finish_reason: toolName ? 'tool_calls' : 'stop',
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  }
}

async function* chatStream(text: string) {
  yield { choices: [{ delta: { content: text }, finish_reason: 'stop' }] }
  yield { choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }
}

const toolsRun = () => mockExecuteTool.mock.calls.map(([toolId]) => toolId)
const sentPayloads = (): ChatPayload[] => mockCreate.mock.calls.map(([payload]) => payload)

async function execute(
  provider: ProviderConfig,
  model: string,
  tools: ProviderToolConfig[],
  overrides: Partial<ProviderRequest> = {}
) {
  const result = await provider.executeRequest({
    model,
    apiKey: 'test-key',
    messages: [{ role: 'user', content: 'Go' }],
    tools,
    ...overrides,
  })
  if (result instanceof ReadableStream) throw new Error('Expected a structured result')
  return result
}

beforeEach(() => {
  modelPicks = []
  mockExecuteTool.mockReset()
  mockExecuteTool.mockResolvedValue({ success: true, output: { ok: true } })
  mockCreate.mockReset()
  mockCreate.mockImplementation(async (payload: ChatPayload) => {
    if (typeof payload.tool_choice === 'object') {
      return chatReply(payload.tool_choice.function.name, '')
    }
    const canCallTools = payload.tools && payload.tool_choice !== 'none'
    return chatReply(
      canCallTools ? modelPicks.shift() : undefined,
      payload.response_format ? '{"value":"formatted"}' : 'prose'
    )
  })
  vi.spyOn(BedrockRuntimeClient.prototype, 'send').mockImplementation(mockSend)
  mockSend.mockReset()
  mockSend.mockImplementation(
    async ({ input }: { input: { toolConfig?: { toolChoice?: { tool?: { name: string } } } } }) => {
      const name = input.toolConfig?.toolChoice?.tool?.name ?? modelPicks.shift()
      return {
        output: {
          message: {
            role: 'assistant',
            content: name
              ? [{ toolUse: { toolUseId: `use-${++callCount}`, name, input: {} } }]
              : [{ text: 'done' }],
          },
        },
        stopReason: name ? 'tool_use' : 'end_turn',
        usage: { inputTokens: 1, outputTokens: 1 },
      }
    }
  )
})

const FORCED_TOOL_PROVIDERS = [
  { name: 'shared chat completions', provider: basetenProvider, model: 'baseten/test/model' },
  { name: 'Groq', provider: groqProvider, model: 'groq/openai/gpt-oss-120b' },
  { name: 'Cerebras', provider: cerebrasProvider, model: 'cerebras/gpt-oss-120b' },
  {
    name: 'Azure chat completions',
    provider: azureOpenAIProvider,
    model: 'azure/gpt-4o',
    overrides: {
      azureEndpoint: 'https://8.8.8.8/openai/deployments/gpt-4o/chat/completions',
      azureApiVersion: '2024-10-21',
    },
  },
  {
    name: 'Bedrock',
    provider: bedrockProvider,
    model: 'bedrock/amazon.nova-pro-v1:0',
    overrides: {
      bedrockAccessKeyId: 'id',
      bedrockSecretKey: 'secret',
      bedrockRegion: 'us-east-1',
    },
  },
]

describe('forced tools', () => {
  it.each(FORCED_TOOL_PROVIDERS)(
    '$name does not run a forced tool again after the model calls another one',
    async ({ provider, model, overrides }) => {
      modelPicks = ['other']
      await execute(provider, model, [tool('send', 'force'), tool('other')], overrides)
      expect(toolsRun()).toEqual(['send', 'other'])
    }
  )

  it.each([
    { name: 'Groq', provider: groqProvider, model: 'groq/openai/gpt-oss-120b' },
    { name: 'Cerebras', provider: cerebrasProvider, model: 'cerebras/gpt-oss-120b' },
  ])('$name runs two forced tools once each', async ({ provider, model }) => {
    await execute(provider, model, [tool('first', 'force'), tool('second', 'force')])
    expect(toolsRun()).toEqual(['first', 'second'])
  })
})

describe('structured output alongside tools', () => {
  const PROVIDERS = [
    { name: 'Groq', provider: groqProvider, model: 'groq/openai/gpt-oss-120b' },
    { name: 'Cerebras', provider: cerebrasProvider, model: 'cerebras/gpt-oss-120b' },
    { name: 'xAI', provider: xAIProvider, model: 'grok-4.3' },
    { name: 'DeepSeek', provider: deepseekProvider, model: 'deepseek-chat' },
  ]
  const CASES = [
    ...PROVIDERS.flatMap((entry) => [
      { ...entry, stream: false, picks: ['lookup', 'act'] },
      { ...entry, stream: false, picks: [] },
    ]),
    { name: 'xAI', provider: xAIProvider, model: 'grok-4.3', stream: true, picks: ['lookup'] },
  ]

  it.each(CASES)(
    '$name (stream: $stream) runs tools $picks, then formats the answer on a tool-free request',
    async ({ provider, model, stream, picks }) => {
      modelPicks = [...picks]
      const result = await execute(provider, model, [tool('lookup'), tool('act')], {
        stream,
        responseFormat: RESPONSE_FORMAT,
      })

      expect(toolsRun()).toEqual(picks)
      const withSchema = sentPayloads().filter((payload) => payload.response_format)
      expect(withSchema).toEqual([sentPayloads().at(-1)])
      expect(withSchema[0].tools).toBeUndefined()
      expect(withSchema[0].stream).toBeUndefined()
      const output = 'execution' in result ? result.execution.output : result
      expect(output.content).toBe('{"value":"formatted"}')
    }
  )

  it('Groq does not stream a schema request that has no tools', async () => {
    await execute(groqProvider, 'groq/openai/gpt-oss-120b', [], {
      stream: true,
      responseFormat: RESPONSE_FORMAT,
    })
    expect(sentPayloads()).toHaveLength(1)
    expect(sentPayloads()[0].stream).toBeUndefined()
  })

  it('DeepSeek puts the schema in the prompt and asks for JSON mode', async () => {
    await execute(deepseekProvider, 'deepseek-chat', [], { responseFormat: RESPONSE_FORMAT })
    expect(sentPayloads()[0].response_format).toEqual({ type: 'json_object' })
    expect(JSON.stringify(sentPayloads()[0].messages)).toContain('JSON Schema')
  })
})

describe('DeepSeek blank JSON answers', () => {
  it.each([
    { label: 'after tools', tools: [tool('lookup')], stream: false },
    { label: 'without tools', tools: [], stream: false },
    { label: 'while streaming', tools: [], stream: true },
  ])('fail the request $label and stay out of the saved history', async ({ tools, stream }) => {
    mockCreate.mockImplementation(async (payload: ChatPayload) => {
      const text = payload.response_format ? '  ' : 'prose'
      return payload.stream ? chatStream(text) : chatReply(undefined, text)
    })
    const captured: unknown[] = []
    const recordContextUsage = vi.fn()
    const request: ProviderRequest = {
      model: 'deepseek-chat',
      apiKey: 'test-key',
      messages: [{ role: 'user', content: 'Go' }],
      tools,
      stream,
      responseFormat: RESPONSE_FORMAT,
    }
    bindConversationRequestContext(request, {
      conversationProvider: { providerId: 'deepseek' },
      agentConversation: {
        captureStep: async (step: { assistant: { content: string } }) => {
          captured.push(step.assistant.content)
        },
        recordContextUsage,
      },
    } as never)

    const run = async () => {
      const result = await deepseekProvider.executeRequest(request)
      if ('stream' in result) {
        const reader = result.stream.getReader()
        while (!(await reader.read()).done) {}
      }
    }
    await expect(run()).rejects.toThrow('empty answer')
    expect(captured).not.toContain('  ')
    expect(recordContextUsage).toHaveBeenCalledOnce()
  })
})

describe('Gemini 2 tool runs', () => {
  function geminiReply(part: Record<string, unknown>) {
    return {
      functionCalls: part.functionCall ? [part.functionCall] : undefined,
      candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP' }],
      usageMetadata: {},
    }
  }

  async function runGemini(replies: unknown[], overrides: Partial<ProviderRequest> = {}) {
    const generateContent = vi.fn()
    for (const reply of replies) generateContent.mockResolvedValueOnce(reply)
    const result = await executeGeminiRequest({
      ai: { models: { generateContent } } as never,
      model: 'gemini-2.5-flash',
      providerType: 'google',
      request: {
        model: 'gemini-2.5-flash',
        apiKey: 'test-key',
        messages: [{ role: 'user', content: 'Go' }],
        tools: [tool('lookup')],
        ...overrides,
      },
    })
    return {
      output: 'execution' in result ? result.execution.output : result,
      configs: generateContent.mock.calls.map(([payload]) => payload.config),
    }
  }

  const prose = geminiReply({ text: 'prose' })
  const formatted = geminiReply({ text: '{"value":"formatted"}' })
  const lookup = geminiReply({ functionCall: { name: 'lookup', args: {} } })
  const act = geminiReply({ functionCall: { name: 'act', args: {} } })

  it.each([
    { label: 'after a tool call', stream: false, replies: [lookup, prose, formatted] },
    { label: 'with no tool call', stream: false, replies: [prose, formatted] },
    { label: 'with no tool call', stream: true, replies: [prose, formatted] },
    {
      label: 'once, keeping other tools available after a forced one',
      stream: false,
      tools: [tool('lookup', 'force'), tool('act')],
      replies: [lookup, act, prose, formatted],
    },
  ])(
    'applies the schema $label (stream: $stream)',
    async ({ stream, replies, tools = [tool('lookup')] }) => {
      const { output, configs } = await runGemini(replies, {
        stream,
        tools,
        responseFormat: RESPONSE_FORMAT,
      })
      expect(configs).toHaveLength(replies.length)
      expect(configs.at(-1)).toMatchObject({
        tools: undefined,
        responseMimeType: 'application/json',
      })
      expect(output.content).toBe('{"value":"formatted"}')
    }
  )

  it('tells the model when every tool call failed, instead of answering with nothing', async () => {
    const { output } = await runGemini([
      geminiReply({ functionCall: { name: 'unknown_tool', args: {} } }),
      geminiReply({ text: 'recovered' }),
    ])
    expect(output.content).toBe('recovered')
  })
})

it('Gemini 3 keeps other tools available after a forced one when it streams a schema run', async () => {
  const parts = [
    { functionCall: { name: 'lookup', args: {} } },
    { functionCall: { name: 'act', args: {} } },
    { text: '{"value":"formatted"}' },
  ]
  const generateContentStream = vi.fn(async (_payload: unknown) => {
    const part = parts.shift()
    return (async function* () {
      yield {
        candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP' }],
        usageMetadata: {},
      }
    })()
  })
  const result = await executeGeminiRequest({
    ai: { models: { generateContentStream } } as never,
    model: 'gemini-3.8-flash',
    providerType: 'google',
    request: {
      model: 'gemini-3.8-flash',
      apiKey: 'test-key',
      stream: true,
      messages: [{ role: 'user', content: 'Go' }],
      tools: [tool('lookup', 'force'), tool('act')],
      responseFormat: RESPONSE_FORMAT,
    },
  })
  if (!('stream' in result)) throw new Error('Expected a streaming execution')
  for await (const _event of result.stream) {
    // Drain the stream so the tool loop runs.
  }

  const configs = generateContentStream.mock.calls.map(
    ([payload]) => (payload as { config: Record<string, unknown> }).config
  )
  expect(configs).toHaveLength(3)
  for (const config of configs) expect(config.tools).toBeDefined()
})
