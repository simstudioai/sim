import type { ImageGenerationInput, ImageProvider } from '@/lib/internal/image/schema'
import { assertNoCustomModelSettings, parseCustomModelId } from '@/lib/media/custom-model'
import { HIGGSFIELD_API_BASE } from '@/lib/media/higgsfield'
import {
  getImageModel,
  getImageModelVariant,
  imageModelDefaults,
  imageModels,
  imageOptionFields,
} from '@/lib/media/image-catalog'

/** Sim limits image prompts independently of larger provider model allowances. */
const MAX_IMAGE_PROMPT_CHARACTERS = 4000

type ImageModel = NonNullable<ReturnType<typeof getImageModel>>

const IMAGE_PROVIDER_LABELS: Record<ImageProvider, string> = {
  openai: 'OpenAI',
  gemini: 'Google Gemini',
  falai: 'Fal.ai',
  higgsfield: 'Higgsfield',
}

/**
 * Image models their provider has shut down that older blocks still store; they fail as retired
 * before a request is sent. A retired Fal.ai legacy ID (no `/`) is already refused as unlisted.
 */
const RETIRED_IMAGE_MODELS = new Set([
  'openai:dall-e-3',
  'openai:gpt-image-1',
  'openai:gpt-image-1.5',
  'openai:gpt-image-1.5-2025-12-16',
  'openai:gpt-image-1-mini',
  'openai:chatgpt-image-latest',
  'falai:fal-ai/gpt-image-1.5',
  'falai:fal-ai/gpt-image-1-mini',
])

/** Resolves a catalog model, or a model ID typed in place of one. */
function resolveImageModel(input: ImageGenerationInput): ImageModel {
  const provider = input.provider as ImageProvider
  const id = input.model || imageModelDefaults[provider]
  const model = getImageModel(provider, id)
  if (model) return model
  const retiredError = new Error(`Unknown or retired ${provider} image model: ${input.model}`)
  if (!input.model || RETIRED_IMAGE_MODELS.has(`${provider}:${input.model}`)) throw retiredError
  // Endpoint paths are left alone: Fal.ai and Higgsfield both name models by vendor path.
  const owner = input.model.includes('/')
    ? undefined
    : imageModels.find(
        (candidate) =>
          candidate.provider !== provider &&
          (candidate.id === input.model || candidate.aliases?.includes(input.model ?? ''))
      )
  if (owner) {
    const ownerLabel = IMAGE_PROVIDER_LABELS[owner.provider]
    throw new Error(`${input.model} is a ${ownerLabel} model. Select ${ownerLabel} as the provider`)
  }
  const customId = parseCustomModelId(input.model, IMAGE_PROVIDER_LABELS[provider])
  if (input.referenceImages?.length) {
    throw new Error(
      `Reference images need a listed model: ${customId} is not one, so it takes the prompt only`
    )
  }
  if (provider === 'falai') {
    if (!customId.includes('/')) throw retiredError
    if (input.useHostedCostTracking)
      throw new Error(
        `Custom Fal.ai endpoints need your own Fal.ai API key: ${customId} is not a listed model`
      )
  }
  assertNoCustomModelSettings(customId, {
    ...Object.fromEntries(imageOptionFields.map((key) => [key, input[key]])),
    seed: input.seed,
    enableSafetyChecker: input.enableSafetyChecker,
    enableWebSearch: input.enableWebSearch,
  })
  return {
    provider,
    id: customId,
    label: customId,
    endpoint: customId,
    requestDefaults: provider === 'openai' ? { n: 1 } : undefined,
  }
}

/** The model as this request calls it: with reference images, its image-input variant. */
function resolveRequestModel(input: ImageGenerationInput): ImageModel {
  const model = resolveImageModel(input)
  const referenceCount = input.referenceImages?.length ?? 0
  if (referenceCount === 0) return model
  const variant = getImageModelVariant(model, true)
  if (!variant?.image) throw new Error(`${model.label} does not accept reference images`)
  const { maxImages } = variant.image
  if (referenceCount > maxImages) {
    throw new Error(
      `${model.label} accepts at most ${maxImages} reference image${maxImages === 1 ? '' : 's'}`
    )
  }
  return variant
}

/** A reference image's bytes, base64 encoded, with the MIME type read from those bytes. */
export interface ReferenceImageData {
  mimeType: string
  base64: string
}

/**
 * Builds only supported settings for the selected image model before a paid request is sent.
 * Without `referenceImages` it still checks that the model takes the input's reference images,
 * so a request can be rejected before any file is read.
 */
export function buildImageGenerationRequest(
  input: ImageGenerationInput,
  referenceImages: readonly ReferenceImageData[] = []
) {
  const model = resolveRequestModel(input)
  if (referenceImages.length > 0 && referenceImages.length !== input.referenceImages?.length) {
    throw new Error('Reference image data does not match the requested reference images')
  }
  if (input.numImages !== undefined && input.numImages !== 1) {
    throw new Error('Image generation returns one image per tool execution; numImages must be 1')
  }
  const minLength = Math.max(3, model.minPromptLength ?? 3)
  const maxLength = Math.min(
    MAX_IMAGE_PROMPT_CHARACTERS,
    model.maxPromptLength ?? MAX_IMAGE_PROMPT_CHARACTERS
  )
  if (input.prompt.length < minLength || input.prompt.length > maxLength) {
    throw new Error(
      `Prompt must be between ${minLength} and ${maxLength} characters for ${model.label}`
    )
  }

  const settings: Record<string, string | number | boolean> = { ...model.requestDefaults }
  for (const key of imageOptionFields) {
    const value = input[key]
    if (value === undefined || value === '' || value === 'default') continue
    const option = model.options?.[key]
    if (!option) throw new Error(`${model.label} does not support ${key}`)
    const nativeValue = option.values.find((item) => String(item) === value)
    if (nativeValue === undefined) throw new Error(`Invalid ${key} for ${model.label}: ${value}`)
    settings[option.field] = nativeValue
  }
  if (input.background === 'transparent' && input.outputFormat === 'jpeg') {
    throw new Error('Transparent backgrounds require PNG or WebP output')
  }
  for (const key of ['enableSafetyChecker', 'enableWebSearch'] as const) {
    if (input[key] === undefined) continue
    const field = model.booleans?.[key]
    if (!field) throw new Error(`${model.label} does not support ${key}`)
    settings[field] = input[key]
  }
  if (input.seed !== undefined) {
    if (!model.seed) throw new Error(`${model.label} does not support seed`)
    settings.seed = input.seed
  }

  const dataUris = referenceImages.map(
    ({ mimeType, base64 }) => `data:${mimeType};base64,${base64}`
  )
  let endpoint: string
  let body: Record<string, unknown>
  if (model.provider === 'openai') {
    const edits = Boolean(input.referenceImages?.length)
    endpoint = `https://api.openai.com/v1/images/${edits ? 'edits' : 'generations'}`
    body = { model: model.id, prompt: input.prompt, ...settings }
    if (dataUris.length) body.images = dataUris.map((imageUrl) => ({ image_url: imageUrl }))
  } else if (model.provider === 'gemini') {
    endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model.id}:generateContent`
    const imageParts = referenceImages.map(({ mimeType, base64 }) => ({
      inlineData: { mimeType, data: base64 },
    }))
    body = {
      contents: [{ parts: [{ text: input.prompt }, ...imageParts] }],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: settings },
    }
  } else if (model.provider === 'higgsfield') {
    endpoint = `${HIGGSFIELD_API_BASE}/${model.endpoint}`
    body = { prompt: input.prompt, ...settings }
  } else {
    endpoint = `https://queue.fal.run/${model.endpoint}`
    body = { prompt: input.prompt, ...settings, ...falReferenceFields(model, dataUris) }
  }
  return { model, endpoint, body }
}

/**
 * Places reference images in a fal endpoint's fields: a `*_urls` field takes a list, any other
 * takes the first image, with the rest in `referenceField` when the endpoint has one.
 */
function falReferenceFields(model: ImageModel, dataUris: string[]): Record<string, unknown> {
  const { imageField, referenceField } = model.image ?? {}
  if (!imageField || dataUris.length === 0) return {}
  if (imageField.endsWith('_urls')) return { [imageField]: dataUris }
  const [first, ...rest] = dataUris
  return referenceField && rest.length > 0
    ? { [imageField]: first, [referenceField]: rest }
    : { [imageField]: first }
}
