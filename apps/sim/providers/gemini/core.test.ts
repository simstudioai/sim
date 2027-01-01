import {
  ApiError,
  type GenerateContentParameters,
  type GenerateContentResponse,
  GoogleGenAI,
} from '@google/genai'
import {
  providersConversationHistoryMock,
  providersConversationHistoryMockFns,
} from '@sim/testing/mocks/providers-conversation-history.mock'
import { providersMock } from '@sim/testing/mocks/providers.mock'
import { toolsMock, toolsMockFns } from '@sim/testing/mocks/tools.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyFailure } from '@/lib/core/errors/failure-log'
import { isNonRetryableExecutionError } from '@/lib/execution/non-retryable-error'
import type { StreamingExecution } from '@/executor/types'
import { executeGeminiRequest } from '@/providers/gemini/core'
import type { ProviderRequest, ProviderResponse, ProviderToolConfig } from '@/providers/types'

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
    ['vertex/gemini-helium', 'MINIMAL'],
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

  describe('pricing', () => {
    /** After the last scheduled Gemini Flash price change, so the result does not depend on the day. */
    beforeEach(() => {
      vi.setSystemTime(new Date('2027-02-01T00:00:00Z'))
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('prices Vertex-only catalog entries using the namespaced model ID', async () => {
      const generateContent = vi.fn().mockResolvedValue(textTurn())
      const result = await run('vertex/gemini-3.8-flash', generateContent)

      expect(result.cost?.input).toBeCloseTo((800 * 1.5 + 200 * 0.15) / 1e6, 10)
      expect(result.cost?.output).toBeCloseTo((100 * 7.5) / 1e6, 10)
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

        expect(result.execution.output.cost?.input).toBeCloseTo((800 * 1.5 + 200 * 0.15) / 1e6, 10)
        expect(result.execution.output.cost?.output).toBeCloseTo((100 * 7.5) / 1e6, 10)
      }
    )
  })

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
  ])('sends a prompt that is only %s as the user message', async (_label, request) => {
    const generateContent = vi.fn().mockResolvedValue(textTurn())

    await expect(run('vertex/gemini-2.5-flash', generateContent, request)).resolves.toMatchObject({
      content: 'answer',
    })

    const sent = generateContent.mock.calls[0][0] as GenerateContentParameters
    expect(sent.contents).toEqual([{ role: 'user', parts: [{ text: 'Write a haiku.' }] }])
    expect(sent.config?.systemInstruction).toBeUndefined()
  })

  it('leaves a request that has a user message as it was', async () => {
    const generateContent = vi.fn().mockResolvedValue(textTurn())

    await run('vertex/gemini-2.5-flash', generateContent, {
      messages: [
        { role: 'system', content: 'Write a haiku.' },
        { role: 'user', content: 'About spring.' },
      ],
    })

    const sent = generateContent.mock.calls[0][0] as GenerateContentParameters
    expect(sent.contents).toEqual([{ role: 'user', parts: [{ text: 'About spring.' }] }])
    expect(sent.config?.systemInstruction).toEqual({ parts: [{ text: 'Write a haiku.' }] })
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

describe('Gemini 4 cache writes', () => {
  const lookup: ProviderToolConfig = {
    id: 'lookup',
    description: 'Look up a record',
    params: {},
    parameters: { type: 'object', properties: { key: { type: 'string' } }, required: [] },
  }

  /** The JSON body the Google SDK puts on the wire, and the URL it goes to. */
  async function sentRequest(
    model: string,
    overrides: Partial<ProviderRequest> = {},
    providerType: 'google' | 'vertex' = 'google'
  ) {
    const fetch = vi.fn(async (url: string | URL | Request, _init?: RequestInit) =>
      String(url).includes('streamGenerateContent')
        ? new Response(`data: ${JSON.stringify(textTurn())}\n\n`, {
            headers: { 'Content-Type': 'text/event-stream' },
          })
        : Response.json(textTurn())
    )
    const ai = new GoogleGenAI({
      apiKey: 'test-key',
      vertexai: providerType === 'vertex',
      httpOptions: { fetch: fetch as typeof globalThis.fetch },
    })
    const result = await executeGeminiRequest({
      ai,
      model,
      providerType,
      request: { model, messages: [{ role: 'user', content: 'Summarize this' }], ...overrides },
    })
    if ('stream' in result) for await (const _event of result.stream) continue
    const [url, init] = fetch.mock.calls[0]
    return { url: String(url), body: JSON.parse(String(init?.body)) }
  }

  it.each([
    ['a single prompt', 'gemini-4-neon', {}],
    ['a model whose id has no version', 'gemini-helium', {}],
    ['a short system prompt', 'gemini-4-carbon', { systemPrompt: 'Be brief.' }],
    ['a streamed answer', 'gemini-4-neon', { stream: true }],
    [
      'a long system prompt its caller says is used once',
      'gemini-4-neon',
      { systemPrompt: 'Rule. '.repeat(4_000), reusesPrompt: false },
    ],
  ])('turns them off for %s', async (_label, model, overrides) => {
    const { body } = await sentRequest(model, overrides)

    expect(body.cacheControl).toEqual({ mode: 'OFF' })
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'Summarize this' }] }])
  })

  it.each([
    ['a tool loop resends its prompt', { tools: [lookup] }],
    [
      'a conversation resends its history',
      {
        messages: [
          { role: 'user' as const, content: 'Hi' },
          { role: 'assistant' as const, content: 'Hello' },
          { role: 'user' as const, content: 'Summarize this' },
        ],
      },
    ],
    ['the next turn of a new conversation will resend it', { reusesPrompt: true }],
    ['a long system prompt is shared between runs', { systemPrompt: 'Rule. '.repeat(4_000) }],
    [
      'a long system prompt is the whole request',
      { systemPrompt: 'Rule. '.repeat(4_000), messages: [] },
    ],
    ['a long system prompt is not in English', { systemPrompt: '規則を守る。'.repeat(1_000) }],
  ])('leaves them on when %s', async (_label, overrides) => {
    const { body } = await sentRequest('gemini-4-neon', overrides)

    expect(body).not.toHaveProperty('cacheControl')
  })

  it('leaves older models, whose cache writes are free, as they were', async () => {
    const { body } = await sentRequest('gemini-3.8-flash')

    expect(body).not.toHaveProperty('cacheControl')
  })

  it('never sends the setting to Vertex AI, which does not accept it', async () => {
    const { url, body } = await sentRequest('gemini-4-neon', {}, 'vertex')

    expect(url).toContain('aiplatform')
    expect(body).not.toHaveProperty('cacheControl')
  })
})
