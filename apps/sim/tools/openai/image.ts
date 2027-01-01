import { createLogger } from '@sim/logger'
import type { BaseImageRequestBody } from '@/tools/openai/types'
import type { ToolConfig } from '@/tools/types'

const logger = createLogger('ImageTool')

const DEFAULT_IMAGE_MODEL = 'gpt-image-2.6-sunburst'

/** Models OpenAI has shut down that saved blocks still name; they run on the current default. */
const RETIRED_IMAGE_MODELS: readonly string[] = [
  'dall-e-2',
  'dall-e-3',
  'gpt-image-1',
  'gpt-image-1-mini',
  'gpt-image-1.5',
  'gpt-image-1.5-2025-12-16',
  'chatgpt-image-latest',
]

const IMAGE_SIZES: readonly string[] = [
  'auto',
  '1024x1024',
  '1536x1024',
  '1024x1536',
  '2560x1440',
  '3840x2160',
]

const IMAGE_QUALITIES: readonly string[] = ['auto', 'low', 'medium', 'high', 'xhigh', 'max']
const IMAGE_BACKGROUNDS: readonly string[] = ['auto', 'transparent', 'opaque']

/** DALL-E 3 settings and the closest ones GPT Image models accept. */
const DALL_E_SIZES: Record<string, string> = { '1024x1792': '1024x1536', '1792x1024': '1536x1024' }
const DALL_E_QUALITIES: Record<string, string> = { standard: 'auto', hd: 'high' }

function resolveImageModel(model: unknown): string {
  const requested = String(model || DEFAULT_IMAGE_MODEL)
  return RETIRED_IMAGE_MODELS.includes(requested) ? DEFAULT_IMAGE_MODEL : requested
}

export const imageTool: ToolConfig = {
  id: 'openai_image',
  name: 'Image Generator',
  description: "Generate images using OpenAI's Image models",
  version: '1.0.0',
  effect: 'read',

  params: {
    model: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description:
        'The model to use, such as gpt-image-2.6-sunburst or gpt-image-2.6-flare. Retired DALL-E and GPT Image 1 models run on gpt-image-2.6-sunburst.',
    },
    prompt: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'A text description of the desired image',
    },
    size: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Image size: auto, 1024x1024, 1536x1024, 1024x1536, 2560x1440, or 3840x2160',
    },
    quality: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Quality: auto, low, medium, or high. GPT Image 2.6 models also accept xhigh and max.',
    },
    background: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Background: auto, transparent, or opaque',
    },
    outputFormat: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Output image format (png, jpeg, webp)',
    },
    moderation: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Moderation level (auto or low)',
    },
    n: {
      type: 'number',
      required: false,
      visibility: 'hidden',
      description: 'Reserved for legacy callers. This tool returns a single generated image.',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Your OpenAI API key',
    },
  },

  request: {
    modelInput: {
      mode: 'project',
      select: (params) => ({ prompt: params.prompt }),
    },
    url: 'https://api.openai.com/v1/images/generations',
    method: 'POST',
    headers: (params) => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.apiKey}`,
    }),
    body: (params) => {
      const requestedSize = String(params.size || '')
      const size = DALL_E_SIZES[requestedSize] ?? requestedSize
      const quality = DALL_E_QUALITIES[params.quality] ?? params.quality
      const body: BaseImageRequestBody = {
        model: resolveImageModel(params.model),
        prompt: params.prompt,
        size: IMAGE_SIZES.includes(size) ? size : 'auto',
        n: 1,
      }
      if (IMAGE_QUALITIES.includes(quality)) body.quality = quality
      if (IMAGE_BACKGROUNDS.includes(params.background)) body.background = params.background
      if (params.outputFormat) body.output_format = params.outputFormat
      if (params.moderation) body.moderation = params.moderation

      return body
    },
  },

  transformResponse: async (response, params) => {
    try {
      const data = await response.json()

      const sanitizedData = structuredClone(data)
      if (sanitizedData.data && Array.isArray(sanitizedData.data)) {
        sanitizedData.data.forEach((item: { b64_json?: string }) => {
          if (item.b64_json) {
            item.b64_json = `[base64 data truncated, length: ${item.b64_json.length}]`
          }
        })
      }

      const modelName = resolveImageModel(params?.model)
      let imageUrl = null
      let base64Image = null

      if (data.data?.[0]?.url) {
        imageUrl = data.data[0].url
        logger.info('Found image URL in response')
      } else if (data.data?.[0]?.b64_json) {
        base64Image = data.data[0].b64_json
        logger.info(
          `Found base64 encoded image in response for ${modelName}`,
          `length: ${base64Image.length}`
        )
      } else {
        logger.error('No image data found in API response:', data)
        throw new Error('No image data found in response')
      }

      if (imageUrl && !base64Image) {
        try {
          logger.info('Fetching generated image...')
          const { fetchRemoteImage } = await import('@/lib/internal/image/fetch')
          const image = await fetchRemoteImage(imageUrl)
          base64Image = image.buffer.toString('base64')
        } catch (error) {
          logger.error('Error fetching or processing image:', error)
        }
      }

      return {
        success: true,
        output: {
          content: imageUrl || 'direct-image',
          image: base64Image || '',
          metadata: {
            model: modelName,
          },
        },
      }
    } catch (error) {
      logger.error('Error in image generation response handling:', error)
      throw error
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Generated image data',
      properties: {
        content: { type: 'string', description: 'Image URL or identifier' },
        image: { type: 'string', description: 'Base64 encoded image data' },
        metadata: {
          type: 'object',
          description: 'Image generation metadata',
          properties: {
            model: { type: 'string', description: 'Model used for image generation' },
          },
        },
      },
    },
  },
}
