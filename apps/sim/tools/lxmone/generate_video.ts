import type { LxmoneGenerateVideoParams, LxmoneVideoTaskResponse } from '@/tools/lxmone/types'
import { LXMONE_VIDEO_TASK_OUTPUTS } from '@/tools/lxmone/types'
import {
  extractLxmoneErrorMessage,
  LXMONE_BASE_URL,
  lxmoneApiKeyParam,
  lxmoneHeaders,
  mapLxmoneVideoTask,
  parseReferenceImageUrls,
} from '@/tools/lxmone/utils'
import type { ToolConfig } from '@/tools/types'

export const lxmoneGenerateVideoTool: ToolConfig<
  LxmoneGenerateVideoParams,
  LxmoneVideoTaskResponse
> = {
  id: 'lxmone_generate_video',
  name: 'lxmone.xyz Generate Video',
  description:
    'Submit an asynchronous video generation task to lxmone.xyz (single-attempt POST returning the task ID).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...lxmoneApiKeyParam,
    model: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Live lxmone.xyz video model ID (e.g., seedance-2.6-flash, kling-4.5-preview, pixverse-v7, happywan, wan3.0-video-s)',
    },
    prompt: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Text description of the video to generate',
    },
    seconds: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Requested video duration in seconds (positive integer)',
    },
    resolution: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Target video resolution supported by the model (e.g., 480p, 720p, 1080p, 2K)',
    },
    aspectRatio: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Aspect ratio supported by the model (e.g., 16:9, 9:16, 1:1, 4:3, 3:4, 21:9)',
    },
    referenceImageUrls: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Optional public HTTP(S) reference image URLs (array or newline-separated list)',
    },
  },
  request: {
    modelInput: {
      mode: 'project',
      select: (params) => ({ prompt: params.prompt }),
    },
    url: () => `${LXMONE_BASE_URL}/v1/videos`,
    method: 'POST',
    headers: (params) => lxmoneHeaders(params.apiKey, true),
    body: (params) => {
      const model = params.model?.trim()
      if (!model) {
        throw new Error('Model ID is required')
      }
      const prompt = params.prompt?.trim()
      if (!prompt) {
        throw new Error('Prompt is required')
      }

      const body: Record<string, unknown> = {
        model,
        prompt,
      }

      if (params.seconds !== undefined) {
        if (!Number.isInteger(params.seconds) || params.seconds < 1) {
          throw new Error('Duration (seconds) must be a positive integer')
        }
        body.seconds = params.seconds
      }

      if (params.resolution?.trim()) {
        body.resolution = params.resolution.trim()
      }

      if (params.aspectRatio?.trim()) {
        body.aspect_ratio = params.aspectRatio.trim()
      }

      const referenceImageUrls = parseReferenceImageUrls(params.referenceImageUrls)
      if (referenceImageUrls) {
        body.reference_image_urls = referenceImageUrls
      }

      return body
    },
  },
  transformResponse: async (response) => {
    const payload = await response.json().catch(() => null)
    if (!response.ok) {
      return {
        success: false,
        retryable: false,
        output: {
          taskId: '',
          status: 'failed',
          model: null,
          progress: null,
          videoUrl: null,
          contentUrl: '',
          error: extractLxmoneErrorMessage(
            payload,
            `lxmone.xyz video submission failed with status ${response.status}`
          ),
        },
        error: extractLxmoneErrorMessage(
          payload,
          `lxmone.xyz video submission failed with status ${response.status}`
        ),
      }
    }

    return {
      success: true,
      output: mapLxmoneVideoTask(payload),
    }
  },
  outputs: LXMONE_VIDEO_TASK_OUTPUTS,
}
