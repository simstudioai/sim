/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getProviderHistoryProtocol } from '@/providers/history-adapters'
import { xAIProvider } from '@/providers/xai'

const fetchMock = vi.fn<typeof fetch>()

const GROK_5_RESULT = {
  id: 'resp_1',
  object: 'response',
  status: 'completed',
  output: [
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'pong' }] },
  ],
  usage: {
    input_tokens: 1270,
    input_tokens_details: { cached_tokens: 1152 },
    output_tokens: 294,
    output_tokens_details: { reasoning_tokens: 252 },
    total_tokens: 1564,
  },
}

describe('xAI models served on the Responses API', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  it('sends Grok 5 to /v1/responses unstored and counts reasoning once', async () => {
    fetchMock.mockResolvedValue(Response.json(GROK_5_RESULT))

    const result = await xAIProvider.executeRequest({
      model: 'grok-5-beta',
      apiKey: 'xai-key',
      reasoningEffort: 'max',
      messages: [{ role: 'user', content: 'ping' }],
    })

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://api.grok.com/v1/responses')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer xai-key')
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: 'grok-5-beta',
      reasoning: { effort: 'max' },
      store: false,
      include: ['reasoning.encrypted_content'],
    })
    // 118 uncached at $1, 1152 cached at $0.10 and 294 output at $3 per 1M tokens.
    expect(result).toMatchObject({
      content: 'pong',
      tokens: { input: 118, cacheRead: 1152, output: 294, total: 1564 },
      cost: { input: 0.0002332, output: 0.000882 },
    })
  })

  it('sends the multi-agent model to /v1/responses, which Chat Completions rejects', async () => {
    fetchMock.mockResolvedValue(Response.json(GROK_5_RESULT))

    await xAIProvider.executeRequest({
      model: 'grok-4.20-multi-agent-0309',
      apiKey: 'xai-key',
      reasoningEffort: 'low',
      messages: [{ role: 'user', content: 'ping' }],
    })

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://api.grok.com/v1/responses')
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: 'grok-4.20-multi-agent-0309',
      reasoning: { effort: 'low' },
    })
  })

  it('refuses tools on the multi-agent model before calling xAI', async () => {
    await expect(
      xAIProvider.executeRequest({
        model: 'grok-4.20-multi-agent-0309',
        apiKey: 'xai-key',
        messages: [{ role: 'user', content: 'ping' }],
        tools: [
          {
            id: 'lookup',
            description: 'Looks something up',
            params: {},
            parameters: { type: 'object', properties: {}, required: [] },
          },
        ],
      })
    ).rejects.toThrow("can't use tools")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('stores history in the format each Grok model is called with', () => {
    expect(getProviderHistoryProtocol('xai', 'grok-5-beta')).toBe('responses')
    expect(getProviderHistoryProtocol('xai', 'grok-4.7')).toBe('chat-completions')
  })
})
