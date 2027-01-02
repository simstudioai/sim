import { jsonResponse } from '@sim/testing/helpers/http'
import { describe, expect, it } from 'vitest'
import {
  lxmoneGenerateImageTool,
  lxmoneGenerateVideoTool,
  lxmoneGetVideoTaskTool,
  lxmoneListModelsTool,
} from '@/tools/lxmone'
import { parseReferenceImageUrls } from '@/tools/lxmone/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'

function getTransform<P, R extends ToolResponse>(
  tool: ToolConfig<P, R>
): NonNullable<ToolConfig<P, R>['transformResponse']> {
  if (!tool.transformResponse) {
    throw new Error(`${tool.id} must define transformResponse`)
  }
  return tool.transformResponse
}

describe('parseReferenceImageUrls', () => {
  it('preserves commas inside URL paths and signed query strings when splitting by newline', () => {
    const cloudinaryUrl = 'https://cdn.example.com/img/w_1080,q_90/frame.png'
    const signedUrl = 'https://cdn.example.com/asset.png?x-oss-process=image/resize,w_720,q_85'

    expect(parseReferenceImageUrls(`${cloudinaryUrl}\r\n  ${signedUrl}  \n`)).toEqual([
      cloudinaryUrl,
      signedUrl,
    ])
  })

  it('rejects non-HTTP(S) schemes and malformed URLs', () => {
    expect(() => parseReferenceImageUrls(['file:///etc/passwd'])).toThrow(/http/i)
    expect(() => parseReferenceImageUrls('javascript:alert(1)')).toThrow(/http/i)
    expect(() => parseReferenceImageUrls('not-a-url')).toThrow(/valid HTTP/i)
  })

  it('returns undefined when empty or whitespace-only', () => {
    expect(parseReferenceImageUrls(undefined)).toBeUndefined()
    expect(parseReferenceImageUrls('   \n\r\n  ')).toBeUndefined()
    expect(parseReferenceImageUrls(['', '   '])).toBeUndefined()
  })
})

describe('lxmone_list_models', () => {
  const catalogPayload = {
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
          name: 'unavailable-model',
          family: 'test',
          purpose: 'video',
          protocol_id: 'async-video-videos',
          billing_mode: 'video',
          available: false,
          description_en: 'Unavailable model',
          pricing_usd: { summary: '$0.10 / request', from_usd: 0.1 },
        },
        {
          name: '   ',
          purpose: 'video',
          available: true,
        },
      ],
    },
  }

  it('filters to available models by default, matches purpose case-insensitively, and formats USD pricing', async () => {
    const transformList = getTransform(lxmoneListModelsTool)

    const defaultRes = await transformList(jsonResponse(catalogPayload), {})
    expect(defaultRes.success).toBe(true)
    expect(defaultRes.output.generatedAt).toBe('2027-01-02T17:47:19+08:00')
    expect(defaultRes.output.total).toBe(2)
    expect(defaultRes.output.models.map((m) => m.name)).toEqual([
      'seedance-2.6-flash',
      'gpt-image-2.6',
    ])

    const videoOnly = await transformList(jsonResponse(catalogPayload), {
      purpose: ' VIDEO ',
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

    const includeUnavailable = await transformList(jsonResponse(catalogPayload), {
      availableOnly: false,
    })
    expect(includeUnavailable.output.total).toBe(3)
  })

  it('normalizes non-ok catalog responses into a structured error', async () => {
    const transformList = getTransform(lxmoneListModelsTool)
    const res = await transformList(
      jsonResponse({ message: 'Catalog temporarily unavailable' }, 503),
      {}
    )
    expect(res).toEqual({
      success: false,
      error: 'Catalog temporarily unavailable',
      output: { generatedAt: null, total: 0, models: [] },
    })
  })
})

describe('lxmone_generate_image', () => {
  it('rejects blank model/prompt and invalid n or responseFormat values before submitting', () => {
    expect(() =>
      lxmoneGenerateImageTool.request.body?.({
        apiKey: 'sk-test-token',
        model: '   ',
        prompt: 'Sunrise',
      })
    ).toThrow(/Model ID is required/i)

    expect(() =>
      lxmoneGenerateImageTool.request.body?.({
        apiKey: 'sk-test-token',
        model: 'seedream-5.5',
        prompt: '   ',
      })
    ).toThrow(/Prompt is required/i)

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
        model: 'seedream-5.5',
        prompt: 'Sunrise',
        n: 1.5,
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

  it('normalizes image items and marks an empty 200 image response non-retryable', async () => {
    const transformImage = getTransform(lxmoneGenerateImageTool)

    const ok = await transformImage(
      jsonResponse({
        created: 1798848000,
        data: [
          {
            url: 'https://cdn.example.com/out-1.png',
            revised_prompt: 'Minimalist ceramic teacup on warm oak',
          },
          {
            b64_json: 'iVBORw0KGgo=',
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
          {
            url: null,
            b64Json: 'iVBORw0KGgo=',
            revisedPrompt: null,
          },
        ],
      },
    })

    const empty = await transformImage(jsonResponse({ created: 1798848000, data: [] }))
    expect(empty).toEqual({
      success: false,
      retryable: false,
      error: 'lxmone.xyz image generation returned no image data',
      output: {
        created: 1798848000,
        imageUrl: null,
        images: [],
      },
    })
  })
})

describe('lxmone_generate_video', () => {
  it('validates seconds and preserves comma-containing reference image URLs in the request body', () => {
    const referenceUrl = 'https://cdn.example.com/img/w_1080,q_90/frame.png'
    expect(
      lxmoneGenerateVideoTool.request.body?.({
        apiKey: 'sk-test-token',
        model: 'seedance-2.6-flash',
        prompt: 'Ocean waves at golden hour',
        seconds: 5,
        resolution: '1080p',
        aspectRatio: '16:9',
        referenceImageUrls: `${referenceUrl}\nhttps://cdn.example.com/frame-2.png`,
      })
    ).toEqual({
      model: 'seedance-2.6-flash',
      prompt: 'Ocean waves at golden hour',
      seconds: 5,
      resolution: '1080p',
      aspect_ratio: '16:9',
      reference_image_urls: [referenceUrl, 'https://cdn.example.com/frame-2.png'],
    })

    expect(() =>
      lxmoneGenerateVideoTool.request.body?.({
        apiKey: 'sk-test-token',
        model: 'seedance-2.6-flash',
        prompt: 'Ocean waves',
        seconds: 0,
      })
    ).toThrow(/positive integer/i)
  })

  it('normalizes task ID aliases and nested output/error fields, and throws when no task ID is present', async () => {
    const transformVideo = getTransform(lxmoneGenerateVideoTool)

    const mapped = await transformVideo(
      jsonResponse({
        task_id: 'vid_12345',
        status: 'failed',
        model: 'kling-4.5-preview',
        progress: 50,
        output: { video_url: 'https://cdn.example.com/vid_12345.mp4' },
        error: { message: 'Safety filter rejected frame' },
      })
    )
    expect(mapped).toEqual({
      success: true,
      output: {
        taskId: 'vid_12345',
        status: 'failed',
        model: 'kling-4.5-preview',
        progress: 50,
        videoUrl: 'https://cdn.example.com/vid_12345.mp4',
        contentUrl: 'https://lxmone.xyz/v1/videos/vid_12345/content',
        error: 'Safety filter rejected frame',
      },
    })

    await expect(transformVideo(jsonResponse({ status: 'queued' }))).rejects.toThrow(
      /video task ID/i
    )
  })
})

describe('lxmone_get_video_task', () => {
  it('rejects path traversal and slash-containing task IDs', () => {
    const getUrl = lxmoneGetVideoTaskTool.request.url as (params: {
      apiKey: string
      taskId: string
    }) => string

    expect(() => getUrl({ apiKey: 'sk-test', taskId: '../admin' })).toThrow()
    expect(() => getUrl({ apiKey: 'sk-test', taskId: 'a/b' })).toThrow()
    expect(getUrl({ apiKey: 'sk-test', taskId: 'vid_abc123' })).toBe(
      'https://lxmone.xyz/v1/videos/vid_abc123'
    )
  })

  it('falls back to the requested taskId when omitted in the status payload', async () => {
    const transformStatus = getTransform(lxmoneGetVideoTaskTool)
    const ok = await transformStatus(
      jsonResponse({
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
