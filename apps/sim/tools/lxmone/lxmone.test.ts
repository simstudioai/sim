import { describe, expect, it } from 'vitest'
import { LxmoneBlock, LxmoneBlockMeta } from '@/blocks/blocks/lxmone'
import {
  lxmoneGenerateImageTool,
  lxmoneGenerateVideoTool,
  lxmoneGetVideoTaskTool,
  lxmoneListModelsTool,
} from '@/tools/lxmone'
import { LXMONE_BASE_URL, parseReferenceImageUrls } from '@/tools/lxmone/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function getTransform<P, R extends ToolResponse>(
  tool: ToolConfig<P, R>
): NonNullable<ToolConfig<P, R>['transformResponse']> {
  if (!tool.transformResponse) {
    throw new Error(`${tool.id} must define transformResponse`)
  }
  return tool.transformResponse
}

describe('lxmone.xyz tools', () => {
  describe('lxmone_list_models', () => {
    it('uses zero-auth fixed public catalog endpoint', () => {
      expect(lxmoneListModelsTool.effect).toBe('read')
      expect(lxmoneListModelsTool.request.method).toBe('GET')
      expect(lxmoneListModelsTool.request.url).toBe(
        `${LXMONE_BASE_URL}/api/v1/docs/model-catalog?lang=en`
      )
      const headers = lxmoneListModelsTool.request.headers({})
      expect(headers).toEqual({ Accept: 'application/json' })
      expect(headers).not.toHaveProperty('Authorization')
    })

    it('filters to available models by default and supports purpose filter', async () => {
      const payload = {
        code: 0,
        message: 'success',
        data: {
          generated_at: '2027-01-02T17:47:19+08:00',
          models: [
            {
              name: 'seedance-2.6-flash',
              family: 'seedance',
              purpose: 'video',
              protocol_id: 'async-video-videos',
              billing_mode: 'video',
              available: true,
              description_en: 'Fast multimodal video model',
              pricing_usd: { summary: 'from $0.0398/sec', from_usd: 0.0398 },
            },
            {
              name: 'gpt-image-2.6',
              family: 'gpt-image',
              purpose: 'image',
              protocol_id: 'openai-images',
              billing_mode: 'image',
              available: true,
              description_en: 'OpenAI-compatible image model',
              pricing_usd: { summary: '$0.0044 / image', from_usd: 0.0044 },
            },
            {
              name: 'paused-model',
              family: 'test',
              purpose: 'video',
              protocol_id: 'async-video-videos',
              billing_mode: 'video',
              available: false,
              description_en: 'Unavailable model',
              pricing_usd: { summary: '$0.10 / request', from_usd: 0.1 },
            },
          ],
        },
      }

      const transformList = getTransform(lxmoneListModelsTool)
      const defaultRes = await transformList(jsonResponse(payload), {})
      expect(defaultRes.success).toBe(true)
      expect(defaultRes.output.generatedAt).toBe('2027-01-02T17:47:19+08:00')
      expect(defaultRes.output.total).toBe(2)
      expect(defaultRes.output.models.map((m) => m.name)).toEqual([
        'seedance-2.6-flash',
        'gpt-image-2.6',
      ])

      const videoOnly = await transformList(jsonResponse(payload), {
        purpose: 'video',
      })
      expect(videoOnly.success).toBe(true)
      expect(videoOnly.output.total).toBe(1)
      expect(videoOnly.output.models[0]).toEqual({
        name: 'seedance-2.6-flash',
        family: 'seedance',
        purpose: 'video',
        protocolId: 'async-video-videos',
        billingMode: 'video',
        available: true,
        description: 'Fast multimodal video model',
        pricingSummary: 'from $0.0398/sec',
        fromUsd: 0.0398,
      })

      const includeUnavailable = await transformList(jsonResponse(payload), {
        availableOnly: false,
      })
      expect(includeUnavailable.output.total).toBe(3)
    })

    it('returns a clean failure when catalog request fails', async () => {
      const transformList = getTransform(lxmoneListModelsTool)
      const res = await transformList(
        jsonResponse({ message: 'Catalog temporarily unavailable' }, 503),
        {}
      )
      expect(res.success).toBe(false)
      expect(res.error).toBe('Catalog temporarily unavailable')
      expect(res.output).toEqual({ generatedAt: null, total: 0, models: [] })
    })
  })

  describe('lxmone_generate_image', () => {
    it('builds a fixed-host POST request with Bearer auth and modelInput projection', () => {
      expect(lxmoneGenerateImageTool.effect).toBe('write')
      expect(lxmoneGenerateImageTool.request.method).toBe('POST')
      expect(lxmoneGenerateImageTool.postProcess).toBeUndefined()

      const params = {
        apiKey: 'sk-test-token',
        model: 'gpt-image-2.6',
        prompt: 'A minimalist ceramic teacup on warm oak wood',
        size: '1024x1024',
        n: 2,
        responseFormat: 'url',
      }
      const url =
        typeof lxmoneGenerateImageTool.request.url === 'function'
          ? lxmoneGenerateImageTool.request.url(params)
          : lxmoneGenerateImageTool.request.url

      expect(url).toBe('https://lxmone.xyz/v1/images/generations')
      expect(lxmoneGenerateImageTool.request.headers(params)).toEqual({
        Authorization: 'Bearer sk-test-token',
        'Content-Type': 'application/json',
      })
      expect(lxmoneGenerateImageTool.request.body?.(params)).toEqual({
        model: 'gpt-image-2.6',
        prompt: 'A minimalist ceramic teacup on warm oak wood',
        size: '1024x1024',
        n: 2,
        response_format: 'url',
      })
      expect(lxmoneGenerateImageTool.request.modelInput).toBeDefined()
    })

    it('maps OpenAI-compatible image output and marks HTTP errors non-retryable', async () => {
      const transformImage = getTransform(lxmoneGenerateImageTool)
      const ok = await transformImage(
        jsonResponse({
          created: 1798848000,
          data: [
            {
              url: 'https://cdn.example.com/out-1.png',
              revised_prompt: 'Minimalist ceramic teacup on warm oak',
            },
          ],
        })
      )
      expect(ok).toEqual({
        success: true,
        output: {
          created: 1798848000,
          imageUrl: 'https://cdn.example.com/out-1.png',
          images: [
            {
              url: 'https://cdn.example.com/out-1.png',
              b64Json: null,
              revisedPrompt: 'Minimalist ceramic teacup on warm oak',
            },
          ],
        },
      })

      const err = await transformImage(
        jsonResponse({ code: 'INVALID_API_KEY', message: 'Invalid API key' }, 401)
      )
      expect(err.success).toBe(false)
      expect(err.retryable).toBe(false)
      expect(err.error).toBe('Invalid API key')
    })

    it('rejects invalid n or responseFormat values before submitting', () => {
      expect(() =>
        lxmoneGenerateImageTool.request.body?.({
          apiKey: 'sk-test-token',
          model: 'seedream-5.5',
          prompt: 'Sunrise',
          n: 0,
        })
      ).toThrow(/positive integer/i)

      expect(() =>
        lxmoneGenerateImageTool.request.body?.({
          apiKey: 'sk-test-token',
          model: 'nano-banana-3',
          prompt: 'Sunrise',
          responseFormat: 'invalid',
        })
      ).toThrow(/responseFormat/i)
    })
  })

  describe('lxmone_generate_video', () => {
    it('submits a single-attempt POST without postProcess polling', () => {
      expect(lxmoneGenerateVideoTool.effect).toBe('write')
      expect(lxmoneGenerateVideoTool.request.method).toBe('POST')
      expect(lxmoneGenerateVideoTool.postProcess).toBeUndefined()

      const params = {
        apiKey: 'sk-test-token',
        model: 'seedance-2.6-flash',
        prompt: 'Ocean waves at golden hour, slow dolly in',
        seconds: 5,
        resolution: '1080p',
        aspectRatio: '16:9',
        referenceImageUrls: 'https://example.com/frame-1.png\nhttps://example.com/frame-2.png',
      }
      const url =
        typeof lxmoneGenerateVideoTool.request.url === 'function'
          ? lxmoneGenerateVideoTool.request.url(params)
          : lxmoneGenerateVideoTool.request.url

      expect(url).toBe('https://lxmone.xyz/v1/videos')
      expect(lxmoneGenerateVideoTool.request.headers(params)).toEqual({
        Authorization: 'Bearer sk-test-token',
        'Content-Type': 'application/json',
      })
      expect(lxmoneGenerateVideoTool.request.body?.(params)).toEqual({
        model: 'seedance-2.6-flash',
        prompt: 'Ocean waves at golden hour, slow dolly in',
        seconds: 5,
        resolution: '1080p',
        aspect_ratio: '16:9',
        reference_image_urls: [
          'https://example.com/frame-1.png',
          'https://example.com/frame-2.png',
        ],
      })
      expect(lxmoneGenerateVideoTool.request.modelInput).toBeDefined()
    })

    it('returns the task ID and contentUrl on submit and marks errors non-retryable', async () => {
      const transformVideo = getTransform(lxmoneGenerateVideoTool)
      const ok = await transformVideo(
        jsonResponse({
          id: 'vid_12345',
          status: 'queued',
          model: 'kling-4.5-preview',
          progress: 0,
        })
      )
      expect(ok).toEqual({
        success: true,
        output: {
          taskId: 'vid_12345',
          status: 'queued',
          model: 'kling-4.5-preview',
          progress: 0,
          videoUrl: null,
          contentUrl: 'https://lxmone.xyz/v1/videos/vid_12345/content',
          error: null,
        },
      })

      const err = await transformVideo(
        jsonResponse({ error: { message: 'Insufficient balance' } }, 402)
      )
      expect(err.success).toBe(false)
      expect(err.retryable).toBe(false)
      expect(err.error).toBe('Insufficient balance')
    })

    it('rejects non-HTTP reference image URLs', () => {
      expect(() => parseReferenceImageUrls(['file:///etc/passwd'])).toThrow(/http/i)
      expect(() => parseReferenceImageUrls('not-a-url')).toThrow(/valid HTTP/i)
    })
  })

  describe('lxmone_get_video_task', () => {
    it('builds a safe fixed-host GET URL and rejects path traversal task IDs', () => {
      expect(lxmoneGetVideoTaskTool.effect).toBe('read')
      expect(lxmoneGetVideoTaskTool.request.method).toBe('GET')

      const getUrl = lxmoneGetVideoTaskTool.request.url as (params: {
        apiKey: string
        taskId: string
      }) => string

      expect(getUrl({ apiKey: 'sk-test', taskId: 'vid_abc123' })).toBe(
        'https://lxmone.xyz/v1/videos/vid_abc123'
      )
      expect(() => getUrl({ apiKey: 'sk-test', taskId: '../admin' })).toThrow()
    })

    it('maps completed video task status and output URL', async () => {
      const transformStatus = getTransform(lxmoneGetVideoTaskTool)
      const ok = await transformStatus(
        jsonResponse({
          id: 'vid_abc123',
          status: 'completed',
          model: 'pixverse-v7',
          progress: 100,
          video_url: 'https://cdn.example.com/vid_abc123.mp4',
        }),
        { apiKey: 'sk-test', taskId: 'vid_abc123' }
      )
      expect(ok).toEqual({
        success: true,
        output: {
          taskId: 'vid_abc123',
          status: 'completed',
          model: 'pixverse-v7',
          progress: 100,
          videoUrl: 'https://cdn.example.com/vid_abc123.mp4',
          contentUrl: 'https://lxmone.xyz/v1/videos/vid_abc123/content',
          error: null,
        },
      })
    })
  })
})

describe('LxmoneBlock configuration', () => {
  it('selects all four tools and coerces block params cleanly', () => {
    const selectTool = LxmoneBlock.tools.config?.tool
    const mapParams = LxmoneBlock.tools.config?.params
    if (!selectTool || !mapParams) {
      throw new Error('LxmoneBlock must define tool selector and params mapper')
    }

    expect(selectTool({})).toBe('lxmone_list_models')
    expect(selectTool({ operation: 'lxmone_list_models' })).toBe('lxmone_list_models')
    expect(selectTool({ operation: 'lxmone_generate_image' })).toBe('lxmone_generate_image')
    expect(selectTool({ operation: 'lxmone_generate_video' })).toBe('lxmone_generate_video')
    expect(selectTool({ operation: 'lxmone_get_video_task' })).toBe('lxmone_get_video_task')

    expect(
      mapParams(
        {
          operation: 'lxmone_generate_image',
          apiKey: 'sk-test',
          imageModel: 'seedream-5.5',
          prompt: 'Studio glass bottle',
          n: '2',
          size: '1024x1024',
        },
        { operation: 'lxmone_generate_image' }
      )
    ).toMatchObject({
      apiKey: 'sk-test',
      model: 'seedream-5.5',
      prompt: 'Studio glass bottle',
      n: 2,
      size: '1024x1024',
    })

    expect(
      mapParams(
        {
          operation: 'lxmone_generate_video',
          apiKey: 'sk-test',
          videoModel: 'wan3.0-video-s',
          prompt: 'Mountain ridge clouds',
          seconds: '10',
          resolution: '720p',
          aspectRatio: '16:9',
        },
        { operation: 'lxmone_generate_video' }
      )
    ).toMatchObject({
      apiKey: 'sk-test',
      model: 'wan3.0-video-s',
      prompt: 'Mountain ridge clouds',
      seconds: 10,
      resolution: '720p',
      aspectRatio: '16:9',
    })
  })

  it('exposes only verified live models in dropdown options and valid BlockMeta', () => {
    const imageModelSubBlock = LxmoneBlock.subBlocks.find((sb) => sb.id === 'imageModel')
    const videoModelSubBlock = LxmoneBlock.subBlocks.find((sb) => sb.id === 'videoModel')

    const imageIds = Array.isArray(imageModelSubBlock?.options)
      ? imageModelSubBlock.options.map((o) => o.id)
      : []
    const videoIds = Array.isArray(videoModelSubBlock?.options)
      ? videoModelSubBlock.options.map((o) => o.id)
      : []

    expect(imageIds).toEqual(['gpt-image-2.6', 'seedream-5.5', 'nano-banana-3'])
    expect(videoIds).toEqual([
      'seedance-2.6-flash',
      'kling-4.5-preview',
      'pixverse-v7',
      'happywan',
      'wan3.0-video-s',
    ])
    expect(LxmoneBlockMeta.url).toBe('https://lxmone.xyz')
    expect(LxmoneBlockMeta.templates.length).toBeGreaterThanOrEqual(7)
    expect(LxmoneBlockMeta.skills.length).toBeGreaterThanOrEqual(3)
  })
})
