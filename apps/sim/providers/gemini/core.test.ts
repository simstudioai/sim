import {
  ApiError,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from '@google/genai'
import { providersMock } from '@sim/testing/mocks/providers.mock'
import {
  providersConversationHistoryMock,
  providersConversationHistoryMockFns,
} from '@sim/testing/mocks/providers-conversation-history.mock'
import { toolsMock, toolsMockFns } from '@sim/testing/mocks/tools.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyFailure } from '@/lib/core/errors/failure-log'
import { isNonRetryableExecutionError } from '@/lib/execution/non-retryable-error'
import { renderConversationExecutionRecord } from '@/lib/memory/execution-record'
import type { StreamingExecution } from '@/executor/types'
import { bindConversationGenerationContextWindow } from '@/providers/conversation-generation'
import { markConversationHistoryNotice } from '@/providers/conversation-metadata'
import { executeGeminiRequest } from '@/providers/gemini/core'
import type { Message, ProviderRequest, ProviderResponse } from '@/providers/types'

providersMock.MAX_TOOL_ITERATIONS = 5
const mockCapture = providersConversationHistoryMockFns.mockCaptureProviderConversationStep

const mockExecuteTool = toolsMockFns.mockExecuteTool

vi.mock('@/providers/conversation-history', () => providersConversationHistoryMock)

vi.mock('@/tools', () => toolsMock)
vi.mock('@/providers', () => providersMock)

function textTurn(): GenerateContentResponse {
  return {
    candidates: [{ content: { role: 'model', parts: [{ text: 'answer' }] }, finishReason: 'STOP' }],
    usageMetadata: {
      promptTokenCount: 1000,
      cachedContentTokenCount: 200,
      candidatesTokenCount: 100,
      totalTokenCount: 1100,
    },
  } as GenerateContentResponse
}

async function run(
  model: string,
  generateContent: ReturnType<typeof vi.fn>,
  overrides: Partial<ProviderRequest> = {}
) {
  return (await executeGeminiRequest({
    ai: { models: { generateContent, generateContentStream: vi.fn() } } as never,
    model: model.replace(/^vertex\//i, ''),
    providerType: 'vertex',
    request: {
      model,
      apiKey: 'test-key',
      messages: [{ role: 'user', content: 'Look this up' }],
      temperature: 0.5,
      thinkingLevel: 'medium',
      ...overrides,
    },
  })) as ProviderResponse
}

describe('Vertex Gemini request compatibility', () => {
  beforeEach(() => {
    mockExecuteTool.mockResolvedValue({ success: true, output: { value: 'tool result' } })
  })

  it('captures two same-name calls without IDs before parallel execution and preserves every part', async () => {
    const calls = [
      { name: 'lookup', args: { key: 'a' } },
      { name: 'lookup', args: { key: 'b' } },
    ]
    const content = {
      role: 'model',
      parts: [
        { text: 'Looking up both', thoughtSignature: 'text-signature' },
        ...calls.map((functionCall, index) => ({
          functionCall,
          thoughtSignature: `signature-${index}`,
        })),
      ],
    }
    const generateContent = vi
      .fn()
      .mockResolvedValueOnce({
        functionCalls: calls,
        candidates: [{ content, finishReason: 'STOP' }],
      })
      .mockResolvedValueOnce(textTurn())
    mockExecuteTool.mockImplementation(async (_tool, params) => {
      expect(mockCapture).toHaveBeenCalledWith(expect.anything(), 'gemini', content, {
        input: 0,
        output: 0,
        cacheRead: 0,
      })
      return { success: true, output: { value: params.key } }
    })

    await run('vertex/gemini-3.8-flash', generateContent, {
      tools: [
        {
          id: 'lookup',
          name: 'Lookup',
          description: 'Look up a record',
          parameters: { type: 'object', properties: { key: { type: 'string' } } },
        },
      ],
    })

    expect(mockExecuteTool).toHaveBeenCalledTimes(2)
    expect(mockCapture).toHaveBeenCalledTimes(2)
    const secondRequest = generateContent.mock.calls[1][0] as GenerateContentParameters
    expect(secondRequest.contents).toContainEqual(content)
    expect(secondRequest.contents).toContainEqual({
      role: 'user',
      parts: [
        { functionResponse: { name: 'lookup', response: { value: 'a' } } },
        { functionResponse: { name: 'lookup', response: { value: 'b' } } },
      ],
    })
  })

  it.each([
    'gemini-4-argon',
    'vertex/gemini-3.8-flash',
    'vertex/gemini-3.7-flash',
    'vertex/gemini-3.6-flash',
    'vertex/gemini-3.5-flash-lite',
  ])('uses thinking levels and omits ignored temperature for %s', async (model) => {
    const generateContent = vi.fn().mockResolvedValue(textTurn())
    await run(model, generateContent)

    const params = generateContent.mock.calls[0][0] as GenerateContentParameters
    expect(params.model).toBe(model.replace('vertex/', ''))
    expect(params.config).not.toHaveProperty('temperature')
    expect(params.config?.thinkingConfig).toEqual({
      thinkingLevel: 'MEDIUM',
      includeThoughts: false,
    })
  })

  /** Omitting thinkingConfig leaves Gemini 3 thinking at its default, so 'none' must send a level. */
  it.each([
    ['vertex/gemini-3.6-flash', 'MINIMAL'],
    ['vertex/gemini-3.8-flash', 'LOW'],
    ['vertex/projects/p/locations/global/publishers/google/models/gemini-3.8-flash', 'LOW'],
  ])("sends the lowest thinking level for 'none' on %s", async (model, thinkingLevel) => {
    const generateContent = vi.fn().mockResolvedValue(textTurn())
    await run(model, generateContent, { thinkingLevel: 'none' })

    expect(generateContent.mock.calls[0][0].config.thinkingConfig).toEqual({
      thinkingLevel,
      includeThoughts: false,
    })
  })

  /** A saved or variable-resolved 'xhigh' bypasses the picker, so models without it must not receive XHIGH. */
  it.each([
    ['gemini-4-neon', 'XHIGH'],
    ['gemini-4-carbon', 'HIGH'],
    ['gemini-3.8-flash', 'HIGH'],
  ])("sends the supported level for 'xhigh' on %s", async (model, thinkingLevel) => {
    const generateContent = vi.fn().mockResolvedValue(textTurn())
    await executeGeminiRequest({
      ai: { models: { generateContent, generateContentStream: vi.fn() } } as never,
      model,
      providerType: 'google',
      request: {
        model,
        apiKey: 'test-key',
        messages: [{ role: 'user', content: 'Look this up' }],
        thinkingLevel: 'xhigh',
      },
    })

    expect(generateContent.mock.calls[0][0].config.thinkingConfig).toEqual({
      thinkingLevel,
      includeThoughts: false,
    })
  })

  it.each(['vertex/gemini-2.5-flash', 'vertex/Custom-Gemini-Model'])(
    'preserves temperature for supported or uncataloged %s',
    async (model) => {
      const generateContent = vi.fn().mockResolvedValue(textTurn())
      await run(model, generateContent)

      expect(generateContent.mock.calls[0][0].config.temperature).toBe(0.5)
    }
  )

  /** The SDK's own retry is off (it would replace every error message), so ours must run. */
  it('replays a transient server error before reporting it', async () => {
    vi.useFakeTimers()
    try {
      const generateContent = vi
        .fn()
        .mockRejectedValueOnce(new ApiError({ message: 'Internal error', status: 500 }))
        .mockResolvedValue(textTurn())

      const pending = run('vertex/gemini-3.8-flash', generateContent)
      await vi.runAllTimersAsync()

      await expect(pending).resolves.toMatchObject({ content: 'answer' })
      expect(generateContent).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('prices Vertex-only catalog entries using the namespaced model ID', async () => {
    const generateContent = vi.fn().mockResolvedValue(textTurn())
    const result = await run('vertex/gemini-3.8-flash', generateContent)

    expect(result.cost?.input).toBeCloseTo((800 * 0.75 + 200 * 0.075) / 1e6, 10)
    expect(result.cost?.output).toBeCloseTo((100 * 3.75) / 1e6, 10)
  })

  it.each([false, true])(
    'retains Vertex pricing when streaming with tools enabled: %s',
    async (withTools) => {
      const generateContentStream = vi.fn().mockImplementation(async function* () {
        yield textTurn()
      })
      const result = (await executeGeminiRequest({
        ai: { models: { generateContentStream } } as never,
        model: 'gemini-3.8-flash',
        providerType: 'vertex',
        request: {
          model: 'vertex/gemini-3.8-flash',
          messages: [{ role: 'user', content: 'Hello' }],
          stream: true,
          ...(withTools
            ? {
                tools: [
                  {
                    id: 'lookup',
                    name: 'lookup',
                    description: 'Look up a query',
                    parameters: { type: 'object', properties: {}, required: [] },
                  },
                ],
              }
            : {}),
        },
      })) as StreamingExecution
      const reader = result.stream.getReader()
      while (!(await reader.read()).done) {}
      reader.releaseLock()

      expect(result.execution.output.cost?.input).toBeCloseTo((800 * 0.75 + 200 * 0.075) / 1e6, 10)
      expect(result.execution.output.cost?.output).toBeCloseTo((100 * 3.75) / 1e6, 10)
    }
  )

  it('echoes IDs and thought signatures for parallel same-name function calls', async () => {
    const functionCalls = [
      { id: 'call-first', name: 'lookup', args: { query: 'first' } },
      { id: 'call-second', name: 'lookup', args: { query: 'second' } },
    ]
    const parts = functionCalls.map((functionCall, index) => ({
      functionCall,
      thoughtSignature: `signature-${index}`,
    }))
    const generateContent = vi
      .fn()
      .mockResolvedValueOnce({
        candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }],
        functionCalls,
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20, totalTokenCount: 30 },
      })
      .mockResolvedValueOnce(textTurn())

    await run('vertex/gemini-3.8-flash', generateContent, {
      tools: [
        {
          id: 'lookup',
          name: 'lookup',
          description: 'Look up a query',
          parameters: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query'],
          },
        },
      ],
    })

    expect(generateContent).toHaveBeenCalledTimes(2)
    const followUp = generateContent.mock.calls[1][0] as GenerateContentParameters
    expect(followUp.contents).toEqual([
      expect.objectContaining({ role: 'user' }),
      { role: 'model', parts },
      {
        role: 'user',
        parts: functionCalls.map(({ id, name }) => ({
          functionResponse: { id, name, response: { value: 'tool result' } },
        })),
      },
    ])
  })
})

describe('Gemini block cost with implicit prompt caching', () => {
  /** input 0.30/M, cachedInput 0.03/M, output 2.50/M. */
  const MODEL = 'gemini-2.5-flash'

  function textTurn(usageMetadata: Record<string, number>) {
    return {
      candidates: [
        {
          content: { role: 'model', parts: [{ text: 'answer' }] },
          finishReason: 'STOP',
        },
      ],
      usageMetadata,
    }
  }

  function toolTurn(usageMetadata: Record<string, number>) {
    return {
      candidates: [
        {
          content: { role: 'model', parts: [{ functionCall: { name: 'lookup', args: {} } }] },
          finishReason: 'STOP',
        },
      ],
      functionCalls: [{ name: 'lookup', args: {} }],
      usageMetadata,
    }
  }

  async function run(generateContent: ReturnType<typeof vi.fn>, withTools = false) {
    return (await executeGeminiRequest({
      ai: { models: { generateContent, generateContentStream: vi.fn() } } as never,
      model: MODEL,
      providerType: 'google',
      request: {
        model: MODEL,
        apiKey: 'test-key',
        messages: [{ role: 'user', content: 'Look this up' }],
        ...(withTools
          ? {
              tools: [
                {
                  id: 'lookup',
                  name: 'lookup',
                  description: 'Lookup',
                  parameters: { type: 'object', properties: {}, required: [] },
                },
              ],
            }
          : {}),
      },
    })) as ProviderResponse
  }

  beforeEach(() => {
    mockExecuteTool.mockResolvedValue({ success: true, output: { value: 'tool result' } })
  })

  it('accumulates the cached and uncached buckets separately across tool-loop turns', async () => {
    const generateContent = vi
      .fn()
      .mockResolvedValueOnce(
        toolTurn({
          promptTokenCount: 10_000,
          cachedContentTokenCount: 6_000,
          candidatesTokenCount: 100,
          totalTokenCount: 10_100,
        })
      )
      .mockResolvedValueOnce(
        textTurn({
          promptTokenCount: 12_000,
          cachedContentTokenCount: 9_000,
          candidatesTokenCount: 200,
          totalTokenCount: 12_200,
        })
      )

    const response = await run(generateContent, true)

    expect(generateContent).toHaveBeenCalledTimes(2)
    expect(response.tokens).toEqual({
      input: 7_000,
      output: 300,
      cacheRead: 15_000,
      total: 22_300,
    })
    expect(response.cost?.input).toBeCloseTo(0.00255, 10)
    expect(response.cost?.output).toBeCloseTo(0.00075, 10)
    expect(response.cost?.total).toBeCloseTo(0.0033, 10)
  })
})

describe('Gemini request with no user content', () => {
  afterEach(() => {
    providersConversationHistoryMockFns.mockGetConversationRequestContext.mockReset()
  })

  it.each([
    ['the system prompt field', { systemPrompt: 'Write a haiku.', messages: [] }],
    [
      'a system message beside an empty user message',
      {
        messages: [
          { role: 'system' as const, content: 'Write a haiku.' },
          { role: 'user' as const, content: '' },
        ],
      },
    ],
  ])('sends a prompt that is only %s once, as the user message', async (_label, request) => {
    const generateContent = vi.fn().mockResolvedValue(textTurn())

    await expect(run('vertex/gemini-2.5-flash', generateContent, request)).resolves.toMatchObject({
      content: 'answer',
    })

    const sent = generateContent.mock.calls[0][0] as GenerateContentParameters
    expect(sent.contents).toEqual([{ role: 'user', parts: [{ text: 'Write a haiku.' }] }])
    expect(sent.config?.systemInstruction).toBeUndefined()
  })

  const prompt = { role: 'user', parts: [{ text: 'Write a haiku.' }] }
  const earlierRun = { role: 'user', parts: [{ text: 'Earlier run.' }] }
  const reply: Message = { role: 'assistant', content: 'First haiku' }
  const replyTurn = { role: 'model', parts: [{ text: 'First haiku' }] }
  const notice: Message = { role: 'user', content: 'Older records were left out.' }
  markConversationHistoryNotice(notice)
  const noticeTurn = { role: 'user', parts: [{ text: notice.content }] }
  const toolCall: Message[] = [
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'call-1', type: 'function', function: { name: 'season', arguments: '{}' } },
      ],
    },
    { role: 'tool', tool_call_id: 'call-1', name: 'season', content: '"spring"' },
  ]
  const toolCallTurns = [
    { role: 'model', parts: [{ functionCall: { id: 'call-1', name: 'season', args: {} } }] },
    {
      role: 'user',
      parts: [
        { functionResponse: { id: 'call-1', name: 'season', response: { value: 'spring' } } },
      ],
    },
  ]
  const record = renderConversationExecutionRecord(toolCall)
  const recordTurn = { role: 'user', parts: [{ text: record.content }] }

  /** A turn written to memory also requires its user message to reach the request. */
  function keepTurnHistory() {
    providersConversationHistoryMockFns.mockGetConversationRequestContext.mockReturnValue({
      agentConversation: {},
      agentMemoryContext: {},
    })
  }

  it.each([
    ['a reply', [reply], [earlierRun, replyTurn, prompt]],
    ['a reply and a notice', [reply, notice], [earlierRun, replyTurn, noticeTurn, prompt]],
    ['a tool call to finish', toolCall, [prompt, ...toolCallTurns]],
    [
      'a reply and two tool calls to finish',
      [reply, ...toolCall, ...toolCall],
      [earlierRun, replyTurn, prompt, ...toolCallTurns, ...toolCallTurns],
    ],
  ])('sends the prompt once, after a history of only %s', async (_label, history, contents) => {
    keepTurnHistory()
    const generateContent = vi.fn().mockResolvedValue(textTurn())

    await run('vertex/gemini-2.5-flash', generateContent, {
      messages: [
        { role: 'system', content: 'Write a haiku.' },
        ...history,
        { role: 'user', content: '' },
      ],
    })

    const sent = generateContent.mock.calls[0][0] as GenerateContentParameters
    expect(sent.contents).toEqual(contents)
    expect(sent.config?.systemInstruction).toBeUndefined()
  })

  it.each([
    [
      'a record, a reply and a notice',
      [record, reply, notice],
      [recordTurn, replyTurn, noticeTurn],
    ],
    ['only a notice', [notice], [noticeTurn]],
    ['a record with no reply', [record], [recordTurn]],
  ])(
    'leaves a retried tool call that follows %s as it was',
    async (_label, history, historyTurns) => {
      keepTurnHistory()
      const generateContent = vi.fn().mockResolvedValue(textTurn())

      await run('vertex/gemini-2.5-flash', generateContent, {
        messages: [{ role: 'system', content: 'Write a haiku.' }, ...history, ...toolCall],
      })

      const sent = generateContent.mock.calls[0][0] as GenerateContentParameters
      expect(sent.contents).toEqual([...historyTurns, ...toolCallTurns])
      expect(sent.config?.systemInstruction).toEqual({ parts: [{ text: 'Write a haiku.' }] })
    }
  )

  it('keeps the prompt, not the words before older replies, when the context window is full', async () => {
    keepTurnHistory()
    const generateContent = vi.fn().mockResolvedValue(textTurn())
    const [call, result] = toolCall
    const longResult = { ...result, content: JSON.stringify('spring '.repeat(2000)) }
    const request: ProviderRequest = {
      model: 'vertex/gemini-2.5-flash',
      apiKey: 'test-key',
      maxTokens: 100,
      messages: [
        { role: 'system', content: 'Write a haiku.' },
        reply,
        reply,
        call,
        longResult,
        ...toolCall,
      ],
    }
    bindConversationGenerationContextWindow(request, 1000)

    await executeGeminiRequest({
      ai: { models: { generateContent, generateContentStream: vi.fn() } } as never,
      model: 'gemini-2.5-flash',
      providerType: 'vertex',
      request,
    })

    const sent = generateContent.mock.calls[0][0] as GenerateContentParameters
    expect(sent.contents).toEqual([prompt, ...toolCallTurns])
  })

  it.each([
    ['messages that all resolved to empty', ''],
    ['nothing but the date an Agent adds', 'Current date: 2026-12-18.'],
  ])('refuses %s as a nonretryable author failure', async (_label, systemContent) => {
    const generateContent = vi.fn().mockResolvedValue(textTurn())

    const error = await run('vertex/gemini-2.5-flash', generateContent, {
      messages: [
        { role: 'system', content: systemContent },
        { role: 'user', content: '' },
      ],
    }).catch((caught: unknown) => caught)

    expect(error).toMatchObject({ name: 'EmptyProviderInputError' })
    expect(isNonRetryableExecutionError(error)).toBe(true)
    expect(classifyFailure(error)).toBe('user')
    expect(generateContent).not.toHaveBeenCalled()
  })
})
