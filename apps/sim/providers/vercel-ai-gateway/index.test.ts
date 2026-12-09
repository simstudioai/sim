import { openaiMock, openaiMockFns } from '@sim/testing/mocks/openai.mock'
import { toolsMock, toolsMockFns } from '@sim/testing/mocks/tools.mock'
import { describe, expect, it, vi } from 'vitest'

vi.mock('openai', () => openaiMock)
vi.mock('@/tools', () => toolsMock)

import type { ProviderResponse } from '@/providers/types'
import { getProviderFromModel } from '@/providers/utils'
import { vercelAIGatewayProvider } from '@/providers/vercel-ai-gateway/index'

const mockCreate = openaiMockFns.mockChatCompletionsCreate

const usage = { prompt_tokens: 1000, completion_tokens: 1000, total_tokens: 2000 }
const textResponse = (content: string) => ({ choices: [{ message: { content } }], usage })

const request = {
  model: 'vercel-ai-gateway/minimax/minimax-m3',
  messages: [{ role: 'user' as const, content: 'Hello' }],
  apiKey: 'gateway-key',
}

describe('vercelAIGatewayProvider', () => {
  it("never attributes or prices usage as the upstream provider's own catalog model", async () => {
    mockCreate.mockResolvedValueOnce(textResponse('hi'))

    const result = (await vercelAIGatewayProvider.executeRequest(request)) as ProviderResponse

    expect(mockCreate.mock.calls[0][0].model).toBe('minimax/minimax-m3')
    expect(getProviderFromModel(result.model)).toBe('vercel-ai-gateway')
    expect(result.cost?.total).toBe(0)
  })

  it('replays signed reasoning_details with the tool result', async () => {
    const reasoningDetails = [
      { type: 'reasoning.text', text: 'Need the tool.', signature: 'signed', index: 0 },
    ]
    toolsMockFns.mockExecuteTool.mockResolvedValue({ success: true, output: { ok: true } })
    mockCreate
      .mockResolvedValueOnce({
        choices: [
          {
            message: {
              content: null,
              reasoning_details: reasoningDetails,
              tool_calls: [
                { id: 'call_1', type: 'function', function: { name: 'my_tool', arguments: '{}' } },
              ],
            },
          },
        ],
        usage,
      })
      .mockResolvedValueOnce(textResponse('done'))

    await vercelAIGatewayProvider.executeRequest({
      ...request,
      tools: [
        {
          id: 'my_tool',
          description: '',
          params: {},
          parameters: { type: 'object', properties: {}, required: [] },
        },
      ],
    })

    const followUp = mockCreate.mock.calls[1][0].messages
    expect(
      followUp.find((message: { role: string }) => message.role === 'assistant')
    ).toMatchObject({ reasoning_details: reasoningDetails })
  })
})

describe('vercelAIGatewayProvider reasoning effort', () => {
  const tool = {
    id: 'my_tool',
    name: 'my_tool',
    description: '',
    params: {},
    parameters: { type: 'object' as const, properties: {}, required: [] },
  }

  it("sends the thinking level of the upstream's catalogue model on every call", async () => {
    toolsMockFns.mockExecuteTool.mockResolvedValue({ success: true, output: { ok: true } })
    mockCreate
      .mockResolvedValueOnce({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                { id: 'call_1', type: 'function', function: { name: 'my_tool', arguments: '{}' } },
              ],
            },
          },
        ],
        usage,
      })
      .mockResolvedValueOnce(textResponse('done'))

    await vercelAIGatewayProvider.executeRequest({
      ...request,
      model: 'vercel-ai-gateway/google/gemini-3.6-flash',
      thinkingLevel: 'minimal',
      tools: [tool],
    })

    expect(mockCreate.mock.calls[0][0].reasoning_effort).toBe('minimal')
    expect(mockCreate.mock.calls[1][0].reasoning_effort).toBe('minimal')
  })

  it('sends the reasoning effort for an upstream OpenAI reasoning model', async () => {
    mockCreate.mockResolvedValueOnce(textResponse('hi'))

    await vercelAIGatewayProvider.executeRequest({
      ...request,
      model: 'vercel-ai-gateway/openai/gpt-5-mini',
      reasoningEffort: 'low',
      thinkingLevel: 'minimal',
    })

    expect(mockCreate.mock.calls[0][0].reasoning_effort).toBe('low')
  })

  it.each([
    ['unset', { model: 'vercel-ai-gateway/google/gemini-3.6-flash' }],
    ['auto', { model: 'vercel-ai-gateway/openai/gpt-5-mini', reasoningEffort: 'auto' }],
    [
      'a level the model does not declare',
      { model: 'vercel-ai-gateway/google/gemini-3.8-flash', thinkingLevel: 'minimal' },
    ],
    [
      'an upstream model missing from the catalogue',
      { model: 'vercel-ai-gateway/minimax/minimax-m3', thinkingLevel: 'high' },
    ],
  ])('sends no reasoning effort when the level is %s', async (_label, overrides) => {
    mockCreate.mockResolvedValueOnce(textResponse('hi'))

    await vercelAIGatewayProvider.executeRequest({ ...request, ...overrides })

    expect(mockCreate.mock.calls[0][0]).not.toHaveProperty('reasoning_effort')
  })

  it.each([
    [
      'a toggle thinking level',
      { model: 'vercel-ai-gateway/zai/glm-4.6', thinkingLevel: 'enabled' },
      undefined,
    ],
    [
      "a toggle model's disabled, which is the gateway's off switch",
      { model: 'vercel-ai-gateway/zai/glm-4.6', thinkingLevel: 'disabled' },
      'none',
    ],
    [
      'reasoning effort on a model that also has thinking',
      { model: 'vercel-ai-gateway/deepseek/deepseek-v4-flash', reasoningEffort: 'high' },
      'high',
    ],
    [
      'none on a model without an off level',
      { model: 'vercel-ai-gateway/google/gemini-3.6-flash', thinkingLevel: 'none' },
      'none',
    ],
    [
      'none on Claude, which the gateway turns into thinking off',
      { model: 'vercel-ai-gateway/anthropic/claude-sonnet-4.6', thinkingLevel: 'none' },
      'none',
    ],
    [
      'max on Claude',
      { model: 'vercel-ai-gateway/anthropic/claude-sonnet-5', thinkingLevel: 'max' },
      'max',
    ],
  ])('maps %s', async (_label, overrides, expected) => {
    mockCreate.mockResolvedValueOnce(textResponse('hi'))

    await vercelAIGatewayProvider.executeRequest({ ...request, ...overrides })

    expect(mockCreate.mock.calls[0][0].reasoning_effort).toBe(expected)
  })

  it('keeps usage attributed to the gateway when the upstream is a catalogue model', async () => {
    mockCreate.mockResolvedValueOnce(textResponse('hi'))

    const result = (await vercelAIGatewayProvider.executeRequest({
      ...request,
      model: 'vercel-ai-gateway/google/gemini-3.6-flash',
      thinkingLevel: 'minimal',
    })) as ProviderResponse

    expect(result.model).toBe('vercel-ai-gateway/google/gemini-3.6-flash')
    expect(getProviderFromModel(result.model)).toBe('vercel-ai-gateway')
    expect(result.cost?.total).toBe(0)
  })
})
