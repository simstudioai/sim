import falModels from '@/lib/media/fal-image-models.json'

export const imageOptionFields = [
  'size',
  'aspectRatio',
  'resolution',
  'quality',
  'background',
  'outputFormat',
  'moderation',
  'safetyTolerance',
  'thinkingLevel',
] as const

type ImageOption = (typeof imageOptionFields)[number]

/** Request settings one image endpoint accepts. */
interface ImageModelSettings {
  endpoint?: string
  output?: string
  options?: Partial<Record<ImageOption, { field: string; values: readonly (string | number)[] }>>
  booleans?: Readonly<Record<string, string>>
  seed?: boolean
  requestDefaults?: Readonly<Record<string, string | number | boolean>>
  minPromptLength?: number
  maxPromptLength?: number
}

/**
 * How a model takes reference images, with the full settings of the request that carries them.
 * A fal model names its image-input sibling endpoint and the field that takes the images: a
 * `*_urls` field takes a list, any other one image, with any further images in `referenceField`.
 */
interface ImageReferenceInput extends ImageModelSettings {
  maxImages: number
  imageField?: string
  referenceField?: string
}

interface ImageModel extends ImageModelSettings {
  provider: 'openai' | 'gemini' | 'falai' | 'higgsfield'
  id: string
  label: string
  aliases?: readonly string[]
  image?: ImageReferenceInput
}

export const imageModelDefaults = {
  openai: 'gpt-image-2.6-sunburst',
  gemini: 'gemini-3.1-flash-image',
  falai: 'nano-banana-2',
  higgsfield: 'higgsfield-ai/soul/standard',
} as const

const sizes = ['auto', '1024x1024', '1536x1024', '1024x1536']
const ratios = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9']
const extremeRatios = [...ratios, '1:4', '4:1', '1:8', '8:1']
const formats = ['png', 'jpeg', 'webp']
const openaiModels = [
  ['gpt-image-2.6-sunburst', 'GPT Image 2.6 Sunburst'],
  ['gpt-image-2.6-flare', 'GPT Image 2.6 Flare'],
  ['gpt-image-2.5-sunburst', 'GPT Image 2.5 Sunburst'],
  ['gpt-image-2.5-flare', 'GPT Image 2.5 Flare'],
  ['gpt-image-2', 'GPT Image 2'],
  ['gpt-image-2.5-sunburst-2026-09-08', 'GPT Image 2.5 Sunburst (2026-09-08)'],
  ['gpt-image-2.5-flare-2026-09-08', 'GPT Image 2.5 Flare (2026-09-08)'],
  ['gpt-image-2-2026-04-21', 'GPT Image 2 (2026-04-21)'],
] as const
const geminiModels = [
  ['gemini-nano-banana-3', 'Nano Banana 3'],
  ['gemini-nano-banana-2.1', 'Nano Banana 2.1'],
  ['gemini-3-pro-image', 'Nano Banana Pro'],
  ['gemini-3.1-flash-image', 'Nano Banana 2'],
  ['gemini-3.1-flash-lite-image', 'Nano Banana 2 Lite'],
  ['gemini-2.5-flash-image', 'Nano Banana'],
] as const
const soulModels = [
  ['higgsfield-ai/soul/standard', 'SOUL'],
  ['higgsfield-ai/soul/v2/standard', 'SOUL V2'],
  ['higgsfield-ai/soul/cinema', 'SOUL Cinema'],
] as const

/** The most reference images any listed model takes, as OpenAI image edits do. */
export const MAX_REFERENCE_IMAGES = 16
/** Combined size of a request's reference images: under 20 MB once base64 encoded, Gemini's inline limit. */
export const MAX_REFERENCE_IMAGES_TOTAL_MB = 14
/** Google documents 14 references for these models; the others work best with up to 3. */
const GEMINI_FULL_REFERENCE_MODELS = [
  'gemini-nano-banana-3',
  'gemini-nano-banana-2.1',
  'gemini-3-pro-image',
  'gemini-3.1-flash-image',
]

/** A model whose reference images go to the same endpoint, with the same settings. */
function withReferenceImages(model: ImageModel, maxImages: number): ImageModel {
  const { provider, id, label, aliases, image, ...settings } = model
  return { ...model, image: { ...settings, maxImages } }
}

/**
 * Current prompt-to-image models, shared by the block and provider request validation. `image`
 * holds the request a model makes once reference images are attached.
 */
export const imageModels: readonly ImageModel[] = [
  ...openaiModels.map(
    ([id, label]): ImageModel =>
      withReferenceImages(
        {
          provider: 'openai',
          id,
          label,
          options: {
            size: {
              field: 'size',
              values: id.startsWith('gpt-image-2') ? [...sizes, '2560x1440', '3840x2160'] : sizes,
            },
            quality: {
              field: 'quality',
              values: [
                'auto',
                'low',
                'medium',
                'high',
                ...(/^gpt-image-2\.[56]/.test(id) ? ['xhigh', 'max'] : []),
              ],
            },
            background: { field: 'background', values: ['auto', 'transparent', 'opaque'] },
            outputFormat: { field: 'output_format', values: formats },
            moderation: { field: 'moderation', values: ['auto', 'low'] },
          },
          requestDefaults: { n: 1, size: 'auto' },
        },
        MAX_REFERENCE_IMAGES
      )
  ),
  ...geminiModels.map(
    ([id, label]): ImageModel =>
      withReferenceImages(
        {
          provider: 'gemini',
          id,
          label,
          aliases: ['gemini-3-pro-image', 'gemini-3.1-flash-image'].includes(id)
            ? [`${id}-preview`]
            : [],
          options: {
            aspectRatio: {
              field: 'aspectRatio',
              values:
                id === 'gemini-nano-banana-3' ||
                id === 'gemini-nano-banana-2.1' ||
                id === 'gemini-3.1-flash-image'
                  ? extremeRatios
                  : ratios,
            },
            ...(!['gemini-2.5-flash-image', 'gemini-3.1-flash-lite-image'].includes(id) && {
              resolution: {
                field: 'imageSize',
                values: [...(id === 'gemini-3.1-flash-image' ? ['512'] : []), '1K', '2K', '4K'],
              },
            }),
          },
        },
        GEMINI_FULL_REFERENCE_MODELS.includes(id) ? 14 : 3
      )
  ),
  ...soulModels.map(
    ([id, label]): ImageModel => ({
      provider: 'higgsfield',
      id,
      label,
      endpoint: id,
      options: {
        aspectRatio: {
          field: 'aspect_ratio',
          values: ['9:16', '16:9', '4:3', '3:4', '1:1', '2:3', '3:2'],
        },
        resolution: { field: 'resolution', values: ['720p', '1080p'] },
      },
      seed: true,
      requestDefaults: { batch_size: 1 },
    })
  ),
  {
    provider: 'higgsfield',
    id: 'z-image/turbo',
    label: 'Z-Image Turbo',
    endpoint: 'z-image/turbo',
    options: {
      aspectRatio: {
        field: 'aspect_ratio',
        values: ['1:1', '2:3', '3:2', '3:4', '4:3', '7:9', '9:7', '9:16', '16:9', '21:9'],
      },
      resolution: { field: 'resolution', values: ['1k', '2k'] },
    },
    seed: true,
    maxPromptLength: 800,
  },
  ...Object.entries(falModels).map(
    ([endpoint, spec]): ImageModel => ({
      ...spec,
      provider: 'falai',
      endpoint,
      id: 'legacyId' in spec ? spec.legacyId : endpoint,
      aliases: 'legacyId' in spec ? [endpoint] : [],
    })
  ),
]

const byId = new Map(imageModels.map((model) => [`${model.provider}:${model.id}`, model]))
for (const model of imageModels) {
  for (const alias of model.aliases ?? []) byId.set(`${model.provider}:${alias}`, model)
}

export function getImageModel(provider: unknown, id: unknown) {
  if (typeof provider !== 'string' || typeof id !== 'string') return undefined
  return byId.get(`${provider}:${id}`)
}

/**
 * The model as one run calls it: its own settings for a prompt alone, or with reference images
 * attached, the endpoint and settings of its `image` input. Undefined when the model takes no
 * reference images.
 */
export function getImageModelVariant(
  model: ImageModel | undefined,
  withReferenceImages: boolean
): ImageModel | undefined {
  if (!model || !withReferenceImages) return model
  if (!model.image) return undefined
  const { maxImages, imageField, referenceField, ...settings } = model.image
  const { provider, id, label, aliases, image } = model
  return { provider, id, label, aliases, image, ...settings }
}
