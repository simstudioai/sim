import { describe, expect, it } from 'vitest'
import { tiktokPublishInitApiDataSchema } from '@/tools/tiktok/api-schemas'
import {
  readTikTokApiResponse,
  readTikTokDraftInitResponse,
  TIKTOK_API_RESPONSE_MAX_BYTES,
} from '@/tools/tiktok/utils'

describe('TikTok tool utilities', () => {
  it('turns non-JSON HTTP failures into a structured TikTok error', async () => {
    const response = new Response('Bad gateway', { status: 502 })

    await expect(readTikTokApiResponse(response, tiktokPublishInitApiDataSchema)).resolves.toEqual({
      data: null,
      error: {
        code: 'http_502',
        message: 'TikTok request failed with HTTP 502: Bad gateway',
      },
      rawBody: 'Bad gateway',
    })
  })

  it('preserves internal publish route failures', async () => {
    const response = Response.json(
      { success: false, output: { publishId: '' }, error: 'Upload failed' },
      { status: 400 }
    )

    await expect(readTikTokDraftInitResponse(response)).resolves.toEqual({
      success: false,
      publishId: '',
      error: 'Upload failed',
    })
  })

  it('validates TikTok response data before exposing it to tools', async () => {
    const response = Response.json({
      data: { publish_id: 123 },
      error: { code: 'ok' },
    })

    await expect(readTikTokApiResponse(response, tiktokPublishInitApiDataSchema)).resolves.toEqual({
      data: null,
      error: {
        code: 'invalid_response',
        message: 'TikTok returned an unexpected data shape',
      },
      rawBody: '{"data":{"publish_id":123},"error":{"code":"ok"}}',
    })
  })

  it('rejects oversized TikTok JSON responses without materializing them unboundedly', async () => {
    const response = new Response('x'.repeat(TIKTOK_API_RESPONSE_MAX_BYTES + 1))

    await expect(readTikTokApiResponse(response, tiktokPublishInitApiDataSchema)).resolves.toEqual({
      data: null,
      error: {
        code: 'invalid_response',
        message: 'TikTok response exceeded the maximum supported size',
      },
      rawBody: '',
    })
  })

  it('surfaces TikTok error codes when the provider omits a message', async () => {
    const response = Response.json({
      data: {},
      error: { code: 'UnknownError' },
    })

    await expect(readTikTokDraftInitResponse(response)).resolves.toEqual({
      success: false,
      publishId: '',
      error: 'UnknownError',
    })
  })
})
