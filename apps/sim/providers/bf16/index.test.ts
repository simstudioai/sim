import { openaiMock, openaiMockFns } from '@sim/testing/mocks/openai.mock'
import { toolsMock } from '@sim/testing/mocks/tools.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('openai', () => openaiMock)
vi.mock('@/tools', () => toolsMock)

import { bf16Provider, resolveBF16Model } from '@/providers/bf16/index'
import type { ProviderResponse } from '@/providers/types'
import { getProviderFromModel } from '@/providers/utils'

const mockCreate = openaiMockFns.mockChatCompletionsCreate

const usage = { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 }

describe('bf16Provider', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('resolves namespaced catalog IDs and keeps bf16/auto intact', () => {
    expect(resolveBF16Model('bf16/deepseek/deepseek-v4.1-flash-uncensored')).toBe(
      'deepseek/deepseek-v4.1-flash-uncensored'
    )
    expect(resolveBF16Model('bf16/qwen/qwen4-35b-a3b-uncensored')).toBe(
      'qwen/qwen4-35b-a3b-uncensored'
    )
    expect(resolveBF16Model('bf16/auto')).toBe('bf16/auto')
    expect(resolveBF16Model('bf16/auto:coding')).toBe('bf16/auto:coding')
  })

  it('rejects requests without an API key', async () => {
    await expect(
      bf16Provider.executeRequest({
        model: 'bf16/deepseek/deepseek-v4.1-flash-uncensored',
        messages: [{ role: 'user', content: 'Hello' }],
      })
    ).rejects.toThrow('API key is required for BF16')
  })

  it('strips the bf16 prefix upstream and attributes usage back to bf16', async () => {
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: '42' } }],
      usage,
    })

    const result = (await bf16Provider.executeRequest({
      model: 'bf16/deepseek/deepseek-v4.1-flash-uncensored',
      messages: [{ role: 'user', content: 'What is 6 * 7?' }],
      apiKey: 'sk-bf16-v1-test',
    })) as ProviderResponse

    expect(mockCreate.mock.calls[0][0].model).toBe('deepseek/deepseek-v4.1-flash-uncensored')
    expect(result.content).toBe('42')
    expect(result.model).toBe('bf16/deepseek/deepseek-v4.1-flash-uncensored')
    expect(getProviderFromModel(result.model)).toBe('bf16')
    expect(result.cost?.total).toBeGreaterThan(0)
  })
})
