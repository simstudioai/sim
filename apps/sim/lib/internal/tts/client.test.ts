import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_TTS_TEXT_BYTES, synthesizeOpenAi } from '@/lib/internal/tts/client'

const fetchMock = vi.fn<typeof fetch>()

describe('TTS provider client', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
  })

  it('rejects oversized text before serializing or contacting a provider', async () => {
    await expect(
      synthesizeOpenAi({ text: 'x'.repeat(MAX_TTS_TEXT_BYTES + 1), apiKey: 'key' })
    ).rejects.toThrow(/TTS text exceeds maximum size/i)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
