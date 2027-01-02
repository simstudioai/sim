import { toArray, toRecord } from '@sim/utils/object'
import type {
  LxmoneGeneratedImage,
  LxmoneGenerateImageParams,
  LxmoneGenerateImageResponse,
} from '@/tools/lxmone/types'
import {
  extractLxmoneErrorMessage,
  LXMONE_BASE_URL,
  lxmoneApiKeyParam,
  lxmoneHeaders,
} from '@/tools/lxmone/utils'
import type { ToolConfig } from '@/tools/types'

const ALLOWED_RESPONSE_FORMATS = new Set(['url', 'b64_json'])

export const lxmoneGenerateImageTool: ToolConfig<
  LxmoneGenerateImageParams,
  LxmoneGenerateImageResponse
> = {
  id: 'lxmone_generate_image',
  name: 'lxmone.xyz Generate Image',
  description:
    'Generate one or more images via lxmone.xyz OpenAI-compatible image models (single-attempt POST).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...lxmoneApiKeyParam,
    model: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Live lxmone.xyz image model ID (e.g., gpt-image-2.6, seedream-5.5, nano-banana-3)',
    },
    prompt: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Text description of the image to generate',
    },
    size: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Output image dimensions (e.g., 1024x1024, 1536x1024, 1024x1536)',
    },
    n: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of images to generate (positive integer)',
    },
    responseFormat: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description: 'Response format: url (default) or b64_json',
    },
  },
  request: {
    modelInput: {
      mode: 'project',
      select: (params) => ({ prompt: params.prompt }),
    },
    url: () => `${LXMONE_BASE_URL}/v1/images/generations`,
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

      if (params.size?.trim()) {
        body.size = params.size.trim()
      }

      if (params.n !== undefined) {
        if (!Number.isInteger(params.n) || params.n < 1) {
          throw new Error('Number of images (n) must be a positive integer')
        }
        body.n = params.n
      }

      if (params.responseFormat?.trim()) {
        const format = params.responseFormat.trim()
        if (!ALLOWED_RESPONSE_FORMATS.has(format)) {
          throw new Error('responseFormat must be "url" or "b64_json"')
        }
        body.response_format = format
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
          created: null,
          imageUrl: null,
          images: [],
        },
        error: extractLxmoneErrorMessage(
          payload,
          `lxmone.xyz image generation failed with status ${response.status}`
        ),
      }
    }

    const root = toRecord(payload)
    const images: LxmoneGeneratedImage[] = toArray(root.data).map((entry) => {
      const item = toRecord(entry)
      return {
        url: typeof item.url === 'string' ? item.url : null,
        b64Json: typeof item.b64_json === 'string' ? item.b64_json : null,
        revisedPrompt: typeof item.revised_prompt === 'string' ? item.revised_prompt : null,
      }
    })

    if (images.length === 0) {
      return {
        success: false,
        retryable: false,
        output: {
          created: typeof root.created === 'number' ? root.created : null,
          imageUrl: null,
          images: [],
        },
        error: 'lxmone.xyz image generation returned no image data',
      }
    }

    return {
      success: true,
      output: {
        created:
          typeof root.created === 'number' && Number.isFinite(root.created) ? root.created : null,
        imageUrl: images[0]?.url ?? null,
        images,
      },
    }
  },
  outputs: {
    created: {
      type: 'number',
      description: 'Unix timestamp when the image response was created',
      nullable: true,
    },
    imageUrl: {
      type: 'string',
      description: 'URL of the first generated image when response_format is url',
      nullable: true,
    },
    images: {
      type: 'array',
      description: 'Generated images returned by lxmone.xyz',
      items: {
        type: 'json',
        properties: {
          url: { type: 'string', description: 'Generated image URL', nullable: true },
          b64Json: {
            type: 'string',
            description: 'Base64-encoded image data when response_format is b64_json',
            nullable: true,
          },
          revisedPrompt: {
            type: 'string',
            description: 'Revised prompt returned by the model, if any',
            nullable: true,
          },
        },
      },
    },
  },
}
