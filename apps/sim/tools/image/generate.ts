import { MAX_REFERENCE_IMAGES_TOTAL_MB } from '@/lib/media/image-catalog'
import type { ImageGenerationParams, ImageGenerationResponse } from '@/tools/image/types'
import type { InternalToolConfig } from '@/tools/types'

type ImageGenerationToolConfig = InternalToolConfig<ImageGenerationParams, ImageGenerationResponse>

export const imageGenerateTool: ImageGenerationToolConfig = {
  id: 'image_generate',
  name: 'Image Generator',
  description:
    'Generate images from a text prompt, and optionally reference images, with OpenAI GPT Image, Google Nano Banana, Higgsfield SOUL and Z-Image, or Fal.ai image models',
  version: '1.0.0',
  effect: 'write',

  params: {
    provider: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Image generation provider: openai, gemini, higgsfield, or falai',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Provider API key',
    },
    model: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Provider model ID, such as gpt-image-2.5-sunburst, gemini-3-pro-image, higgsfield-ai/soul/standard, z-image/turbo, nano-banana-pro, or a fal endpoint ID. An unlisted model ID or endpoint path is sent with the prompt only.',
    },
    prompt: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Text prompt describing the image to generate, up to 4,000 characters. Some models have a lower limit.',
    },
    size: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Provider-specific image size',
    },
    aspectRatio: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Aspect ratio, such as auto, 1:1, 16:9, or 9:16',
    },
    resolution: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Provider-specific image resolution, such as 1K, 2K, 4K, 1k, or 2k',
    },
    quality: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Provider-specific image quality',
    },
    background: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Background setting when supported',
    },
    outputFormat: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Output image format: png, jpeg, or webp where supported',
    },
    moderation: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'OpenAI moderation level: auto or low',
    },
    safetyTolerance: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Fal.ai safety tolerance when supported',
    },
    numImages: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Must be 1; each execution returns one image',
    },
    seed: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Random seed when supported',
    },
    enableSafetyChecker: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Enable the Fal.ai safety checker when supported',
    },
    enableWebSearch: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Enable web search grounding when supported by the selected Fal.ai model',
    },
    thinkingLevel: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Thinking level supported by the selected Fal.ai model',
    },
    referenceImages: {
      type: 'file[]',
      required: false,
      visibility: 'user-or-llm',
      description: `Reference images (PNG, JPEG, or WebP, up to ${MAX_REFERENCE_IMAGES_TOTAL_MB} MB together) for the model to edit or follow. OpenAI, Google Gemini, and most Fal.ai models accept them, each up to its own count; Fal.ai models use their image editing endpoint. Higgsfield models don't accept them.`,
    },
  },

  byok: {
    providerId: 'falai',
    providerName: 'Fal.ai',
    apiKeyParam: 'apiKey',
    appliesTo: (params) => params.provider === 'falai',
  },

  operation: {
    modelInput: {
      mode: 'project',
      select: (params) => ({ prompt: params.prompt }),
    },
    input: (params: ImageGenerationParams) => ({
      provider: params.provider,
      apiKey: params.apiKey,
      model: params.model,
      prompt: params.prompt,
      size: params.size,
      aspectRatio: params.aspectRatio,
      resolution: params.resolution,
      quality: params.quality,
      background: params.background,
      outputFormat: params.outputFormat,
      moderation: params.moderation,
      safetyTolerance: params.safetyTolerance,
      numImages: params.numImages,
      seed: params.seed,
      enableSafetyChecker: params.enableSafetyChecker,
      enableWebSearch: params.enableWebSearch,
      thinkingLevel: params.thinkingLevel,
      referenceImages: params.referenceImages,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = (await response.json()) as {
      error?: string
      content?: string
      image?: string
      imageUrl?: string
      imageFile?: unknown
      fileName?: string
      contentType?: string
      provider?: string
      model?: string
      metadata?: ImageGenerationResponse['output']['metadata']
    }

    if (!response.ok || data.error) {
      return {
        success: false,
        error: data.error || 'Image generation failed',
        output: {
          content: '',
          image: '',
          imageUrl: '',
          provider: data.provider || '',
          model: data.model || '',
          metadata: {
            provider: data.provider || '',
            model: data.model || '',
          },
        },
      }
    }

    const image =
      data.imageFile ||
      data.image ||
      (data.imageUrl
        ? {
            name: data.fileName || 'generated-image.png',
            url: data.imageUrl,
            mimeType: data.contentType || 'image/png',
          }
        : '')

    return {
      success: true,
      output: {
        content: data.content || data.imageUrl || 'direct-image',
        image,
        imageUrl: data.imageUrl || '',
        provider: data.provider || data.metadata?.provider || '',
        model: data.model || data.metadata?.model || '',
        metadata: {
          provider: data.provider || data.metadata?.provider || '',
          model: data.model || data.metadata?.model || '',
          ...data.metadata,
        },
      },
    }
  },

  outputs: {
    content: { type: 'string', description: 'Generated image URL or identifier' },
    image: { type: 'file', description: 'Generated image file' },
    imageUrl: { type: 'string', description: 'Generated image URL' },
    provider: { type: 'string', description: 'Provider used' },
    model: { type: 'string', description: 'Model used' },
    metadata: {
      type: 'json',
      description: 'Generation metadata',
      properties: {
        provider: { type: 'string', description: 'Provider used' },
        model: { type: 'string', description: 'Model used' },
        description: { type: 'string', description: 'Provider description', optional: true },
        revisedPrompt: { type: 'string', description: 'Revised prompt', optional: true },
        seed: { type: 'number', description: 'Seed used for generation', optional: true },
        jobId: { type: 'string', description: 'Provider job ID', optional: true },
        contentType: { type: 'string', description: 'Image MIME type', optional: true },
      },
    },
  },
}
