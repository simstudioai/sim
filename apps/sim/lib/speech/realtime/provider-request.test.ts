import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { requestSpeechCredential } from '@/lib/speech/realtime/provider-request'

describe('requestSpeechCredential', () => {
  it('reports a refusal by provider and status only, never in the provider’s words', async () => {
    const echoed = 'Incorrect API key provided: sk-proj-fixture'
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: { message: echoed } }, { status: 401 }))
    )
    const logger = getMockLogger('SpeechProviderRequest')
    logger.error.mockClear()
    const refusal = requestSpeechCredential({
      provider: 'openai',
      url: 'https://api.openai.com/v1/realtime/client_secrets',
      init: { method: 'POST' },
      schema: z.object({ value: z.string() }),
    })
    await expect(refusal).rejects.toThrow('Speech-to-text service refused the request')
    expect(logger.error).toHaveBeenCalledWith(expect.any(String), {
      provider: 'openai',
      status: 401,
    })
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('sk-proj-fixture')
  })
})
