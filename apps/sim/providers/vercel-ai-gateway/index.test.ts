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
          name: 'my_tool',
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
