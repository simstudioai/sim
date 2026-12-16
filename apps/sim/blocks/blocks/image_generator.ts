import { isRecordLike } from '@sim/utils/object'
import type {
  CanonicalGroup,
  CanonicalModeOverrides,
} from '@sim/workflow-code/catalog/canonical-index'
import { ImageIcon } from '@/components/icons'
import {
  getImageModel,
  getImageModelVariant,
  imageModelDefaults,
  imageModels,
  imageOptionFields,
  MAX_REFERENCE_IMAGES_TOTAL_MB,
} from '@/lib/media/image-catalog'
import { resolveActiveCanonicalValue } from '@/lib/workflows/subblocks/visibility'
import { AuthMode, type BlockConfig, IntegrationType, type SubBlockConfig } from '@/blocks/types'
import { normalizeFileInput, parseOptionalBooleanInput } from '@/blocks/utils'

const REFERENCE_IMAGES_GROUP: CanonicalGroup = {
  canonicalId: 'referenceImages',
  basicId: 'referenceImagesUpload',
  advancedIds: ['referenceImagesInput'],
}

/**
 * Whether the run will send reference images: the serialized `referenceImages`, or else only the
 * upload/reference member in the active mode, since the serializer drops the inactive one.
 */
function hasReferenceImages(values?: Record<string, unknown>) {
  if (!values) return false
  const overrides = isRecordLike(values.__canonicalModes)
    ? (values.__canonicalModes as CanonicalModeOverrides)
    : undefined
  const references =
    values.referenceImages ?? resolveActiveCanonicalValue(REFERENCE_IMAGES_GROUP, values, overrides)
  return Array.isArray(references) ? references.length > 0 : Boolean(references)
}

/** The selected model as a run calls it: its image-input variant once references are attached. */
function selectedImageModel(values?: Record<string, unknown>) {
  const model = getImageModel(values?.provider, values?.model)
  return getImageModelVariant(model, Boolean(model?.image) && hasReferenceImages(values))
}

/** Shows a field only for a selected model that `accepts`. */
function modelCondition(accepts: (values?: Record<string, unknown>) => unknown) {
  return (values?: Record<string, unknown>) => ({
    field: 'model',
    value: accepts(values) ? [String(values?.model)] : [],
  })
}

const acceptsReferenceImages = modelCondition(
  (values) => getImageModel(values?.provider, values?.model)?.image
)

/**
 * Whether a stored setting belongs to the model's other endpoint: one the run's endpoint
 * rejects but the other accepts, left over from attaching or removing references, such as a
 * size of `auto` that only FLUX.2 [pro] edits take. It is dropped so the model default applies;
 * any other value goes through to the request's own validation.
 */
function isStaleSetting(
  value: unknown,
  option: { values: readonly (string | number)[] },
  otherOption: { values: readonly (string | number)[] } | undefined
) {
  const accepts = (choices?: readonly (string | number)[]) =>
    choices?.some((choice) => String(choice) === String(value)) ?? false
  return !accepts(option.values) && accepts(otherOption?.values)
}

/**
 * The reference images a run sends. Text that is not a file object, such as a file ID or a URL,
 * goes on as is: the executor resolves a file ID and refuses anything else, so a reference
 * never silently becomes a prompt-only run. An empty list fails for the same reason: the upload
 * field stores no value once its last file is removed, so an empty list is a reference that
 * resolved to no files, and running without it would drop the edit-only settings too.
 */
function referenceImageInput(value: unknown): unknown[] | undefined {
  if (isEmptyList(value)) {
    throw new Error(
      'Reference Images resolved to no files. Check the referenced output, or clear the field to generate from the prompt alone.'
    )
  }
  const files = normalizeFileInput(value)
  if (files) return files
  return typeof value === 'string' && value.trim() ? [value.trim()] : undefined
}

function isEmptyList(value: unknown): boolean {
  if (Array.isArray(value)) return value.length === 0
  return typeof value === 'string' && /^\[\s*\]$/.test(value.trim())
}

export const ImageGeneratorBlock: BlockConfig = {
  type: 'image_generator',
  name: 'Image Generator',
  description: 'Generate images',
  hideFromToolbar: true,
  sunset: { status: 'legacy', replacedBy: 'image_generator_v2' },
  authMode: AuthMode.ApiKey,
  longDescription:
    'Integrate Image Generator into the workflow. Can generate images using DALL-E 3 and GPT Image models.',
  docsLink: 'https://docs.sim.ai/integrations/image_generator',
  category: 'blocks',
  integrationType: IntegrationType.AI,
  bgColor: '#4D5FFF',
  icon: ImageIcon,
  canvasPresentation: {
    defaultTitle: 'Image Generator',
    sentences: {
      default: [
        { text: 'Generate an image from', field: 'prompt', core: true },
        { text: 'with', field: 'model' },
      ],
    },
  },
  subBlocks: [
    {
      id: 'model',
      title: 'Model',
      type: 'dropdown',
      options: [
        { label: 'DALL-E 3', id: 'dall-e-3' },
        { label: 'GPT Image 1', id: 'gpt-image-1' },
        { label: 'GPT Image 2', id: 'gpt-image-2' },
      ],
      value: () => 'dall-e-3',
    },
    {
      id: 'prompt',
      title: 'Prompt',
      type: 'long-input',
      required: true,
      placeholder: 'Describe the image you want to generate...',
    },
    {
      id: 'size',
      title: 'Size',
      type: 'dropdown',
      options: [
        { label: '1024x1024', id: '1024x1024' },
        { label: '1024x1792', id: '1024x1792' },
        { label: '1792x1024', id: '1792x1024' },
      ],
      value: () => '1024x1024',
      condition: { field: 'model', value: 'dall-e-3' },
      dependsOn: ['model'],
    },
    {
      id: 'size',
      title: 'Size',
      type: 'dropdown',
      options: [
        { label: 'Auto', id: 'auto' },
        { label: '1024x1024', id: '1024x1024' },
        { label: '1536x1024', id: '1536x1024' },
        { label: '1024x1536', id: '1024x1536' },
      ],
      value: () => 'auto',
      condition: { field: 'model', value: 'gpt-image-1' },
      dependsOn: ['model'],
    },
    {
      id: 'size',
      title: 'Size',
      type: 'dropdown',
      options: [
        { label: 'Auto', id: 'auto' },
        { label: 'Square (1024x1024)', id: '1024x1024' },
        { label: 'Portrait (1024x1536)', id: '1024x1536' },
        { label: 'Landscape (1536x1024)', id: '1536x1024' },
        { label: '2K (2560x1440)', id: '2560x1440' },
        { label: '4K (3840x2160)', id: '3840x2160' },
      ],
      value: () => 'auto',
      condition: { field: 'model', value: 'gpt-image-2' },
      dependsOn: ['model'],
    },
    {
      id: 'quality',
      title: 'Quality',
      type: 'dropdown',
      options: [
        { label: 'Standard', id: 'standard' },
        { label: 'HD', id: 'hd' },
      ],
      value: () => 'standard',
      condition: { field: 'model', value: 'dall-e-3' },
      dependsOn: ['model'],
    },
    {
      id: 'quality',
      title: 'Quality',
      type: 'dropdown',
      options: [
        { label: 'Auto', id: 'auto' },
        { label: 'Low', id: 'low' },
        { label: 'Medium', id: 'medium' },
        { label: 'High', id: 'high' },
      ],
      value: () => 'auto',
      condition: { field: 'model', value: ['gpt-image-1', 'gpt-image-2'] },
      dependsOn: ['model'],
    },
    {
      id: 'style',
      title: 'Style',
      type: 'dropdown',
      options: [
        { label: 'Vivid', id: 'vivid' },
        { label: 'Natural', id: 'natural' },
      ],
      value: () => 'vivid',
      condition: { field: 'model', value: 'dall-e-3' },
      dependsOn: ['model'],
    },
    {
      id: 'background',
      title: 'Background',
      type: 'dropdown',
      options: [
        { label: 'Auto', id: 'auto' },
        { label: 'Transparent', id: 'transparent' },
        { label: 'Opaque', id: 'opaque' },
      ],
      value: () => 'auto',
      condition: { field: 'model', value: 'gpt-image-1' },
      dependsOn: ['model'],
    },
    {
      id: 'background',
      title: 'Background',
      type: 'dropdown',
      options: [
        { label: 'Auto', id: 'auto' },
        { label: 'Opaque', id: 'opaque' },
      ],
      value: () => 'auto',
      condition: { field: 'model', value: 'gpt-image-2' },
      dependsOn: ['model'],
    },
    {
      id: 'outputFormat',
      title: 'Output Format',
      type: 'dropdown',
      options: [
        { label: 'PNG', id: 'png' },
        { label: 'JPEG', id: 'jpeg' },
        { label: 'WebP', id: 'webp' },
      ],
      value: () => 'png',
      condition: { field: 'model', value: ['gpt-image-1', 'gpt-image-2'] },
      dependsOn: ['model'],
    },
    {
      id: 'moderation',
      title: 'Moderation',
      type: 'dropdown',
      options: [
        { label: 'Auto', id: 'auto' },
        { label: 'Low', id: 'low' },
      ],
      value: () => 'auto',
      condition: { field: 'model', value: ['gpt-image-1', 'gpt-image-2'] },
      dependsOn: ['model'],
    },
    {
      id: 'apiKey',
      title: 'API Key',
      type: 'short-input',
      required: true,
      placeholder: 'Enter your OpenAI API key',
      password: true,
      connectionDroppable: false,
    },
  ],
  tools: {
    access: ['openai_image'],
    config: {
      tool: () => 'openai_image',
      params: (params) => {
        if (!params.apiKey) {
          throw new Error('API key is required')
        }
        if (!params.prompt) {
          throw new Error('Prompt is required')
        }

        const model = params.model || 'dall-e-3'

        const ALLOWED_SIZES: Record<string, string[]> = {
          'dall-e-3': ['1024x1024', '1024x1792', '1792x1024'],
          'gpt-image-1': ['auto', '1024x1024', '1536x1024', '1024x1536'],
          'gpt-image-2': ['auto', '1024x1024', '1536x1024', '1024x1536', '2560x1440', '3840x2160'],
        }
        const ALLOWED_QUALITIES: Record<string, string[]> = {
          'dall-e-3': ['standard', 'hd'],
          'gpt-image-1': ['auto', 'low', 'medium', 'high'],
          'gpt-image-2': ['auto', 'low', 'medium', 'high'],
        }
        const ALLOWED_BACKGROUNDS: Record<string, string[]> = {
          'gpt-image-1': ['auto', 'transparent', 'opaque'],
          'gpt-image-2': ['auto', 'opaque'],
        }

        const defaultSize = model === 'dall-e-3' ? '1024x1024' : 'auto'
        const size = ALLOWED_SIZES[model]?.includes(params.size) ? params.size : defaultSize

        const baseParams = {
          prompt: params.prompt,
          model,
          size,
          apiKey: params.apiKey,
        }

        if (model === 'dall-e-3') {
          const quality = ALLOWED_QUALITIES['dall-e-3'].includes(params.quality)
            ? params.quality
            : 'standard'
          const style = ['vivid', 'natural'].includes(params.style) ? params.style : 'vivid'
          return { ...baseParams, quality, style }
        }
        if (model === 'gpt-image-1' || model === 'gpt-image-2') {
          const quality = ALLOWED_QUALITIES[model].includes(params.quality)
            ? params.quality
            : undefined
          const background = ALLOWED_BACKGROUNDS[model].includes(params.background)
            ? params.background
            : undefined
          return {
            ...baseParams,
            ...(quality && { quality }),
            ...(background && { background }),
            ...(params.outputFormat && { outputFormat: params.outputFormat }),
            ...(params.moderation && { moderation: params.moderation }),
          }
        }

        return baseParams
      },
    },
  },
  inputs: {
    prompt: { type: 'string', description: 'Image description prompt' },
    model: { type: 'string', description: 'Image generation model' },
    size: { type: 'string', description: 'Image dimensions' },
    quality: { type: 'string', description: 'Image quality level' },
    style: { type: 'string', description: 'Image style' },
    background: { type: 'string', description: 'Background type' },
    outputFormat: { type: 'string', description: 'Output image format (png, jpeg, webp)' },
    moderation: { type: 'string', description: 'Moderation level (auto or low)' },
    apiKey: { type: 'string', description: 'OpenAI API key' },
  },
  outputs: {
    content: { type: 'string', description: 'Generation response' },
    image: { type: 'file', description: 'Generated image file (UserFile)' },
    metadata: { type: 'json', description: 'Generation metadata' },
  },
}

export const ImageGeneratorV2Block: BlockConfig = {
  type: 'image_generator_v2',
  name: 'Image Generator',
  description: 'Generate images',
  authMode: AuthMode.ApiKey,
  longDescription:
    'Generate images using OpenAI GPT Image, Google Nano Banana, Higgsfield SOUL and Z-Image, or Fal.ai image models.',
  docsLink: 'https://docs.sim.ai/integrations/image_generator',
  category: 'blocks',
  integrationType: IntegrationType.AI,
  bgColor: '#4D5FFF',
  icon: ImageIcon,
  canvasPresentation: {
    defaultTitle: 'Image Generator',
    sentences: {
      default: [
        { text: 'Generate an image from', field: 'prompt', core: true },
        { text: 'with', field: 'model' },
      ],
    },
  },
  subBlocks: [
    {
      id: 'provider',
      title: 'Provider',
      type: 'dropdown',
      options: [
        { label: 'OpenAI', id: 'openai' },
        { label: 'Google Gemini', id: 'gemini' },
        { label: 'Higgsfield', id: 'higgsfield' },
        { label: 'Fal.ai (Multi-Model)', id: 'falai' },
      ],
      commandSearchable: true,
      value: () => 'falai',
    },
    ...(['openai', 'gemini', 'higgsfield', 'falai'] as const).map(
      (provider): SubBlockConfig => ({
        id: 'model',
        title: 'Model',
        type: 'combobox',
        placeholder: 'Type or select a model...',
        mediaModelOptions: true,
        restoreDefaultWhenCleared: true,
        options: (params) =>
          imageModels
            .filter((model) => !params || model.provider === provider)
            .flatMap((model) => [
              { label: model.label, id: model.id },
              ...(model.aliases ?? []).map((id) => ({ id, label: model.label, hidden: true })),
            ]),
        value: () => imageModelDefaults[provider],
        condition: { field: 'provider', value: provider },
        dependsOn: ['provider'],
        required: true,
      })
    ),
    {
      id: 'prompt',
      title: 'Prompt',
      type: 'long-input',
      required: true,
      placeholder: 'Describe the image you want to generate...',
    },
    {
      id: 'referenceImagesUpload',
      title: 'Reference Images',
      type: 'file-upload',
      canonicalParamId: 'referenceImages',
      placeholder: `Upload reference images (up to ${MAX_REFERENCE_IMAGES_TOTAL_MB} MB in total)`,
      mode: 'basic',
      multiple: true,
      maxSize: MAX_REFERENCE_IMAGES_TOTAL_MB,
      maxTotalSize: MAX_REFERENCE_IMAGES_TOTAL_MB,
      acceptedTypes: '.jpg,.jpeg,.png,.webp',
      condition: acceptsReferenceImages,
      required: false,
    },
    {
      id: 'referenceImagesInput',
      title: 'Reference Images',
      type: 'short-input',
      canonicalParamId: 'referenceImages',
      placeholder: 'Reference images from previous blocks',
      mode: 'advanced',
      condition: acceptsReferenceImages,
      required: false,
    },
    ...imageOptionFields.map(
      (key): SubBlockConfig => ({
        id: key,
        title: {
          size: 'Size',
          aspectRatio: 'Aspect Ratio',
          resolution: 'Resolution',
          quality: 'Quality',
          background: 'Background',
          outputFormat: 'Output Format',
          moderation: 'Moderation',
          safetyTolerance: 'Safety Tolerance',
          thinkingLevel: 'Thinking Level',
        }[key],
        type: 'dropdown',
        value: () => 'default',
        dependsOn: ['provider', 'model'],
        condition: modelCondition((values) => selectedImageModel(values)?.options?.[key]),
        options: (params) => [
          { id: 'default', label: 'Model default' },
          ...(params
            ? (selectedImageModel(params.values)?.options?.[key]?.values ?? [])
            : [
                ...new Set(
                  imageModels.flatMap((model) =>
                    [model, model.image].flatMap(
                      (settings) => settings?.options?.[key]?.values ?? []
                    )
                  )
                ),
              ]
          ).map((value) => ({
            id: String(value),
            label: String(value),
          })),
        ],
      })
    ),
    ...(['enableSafetyChecker', 'enableWebSearch'] as const).map(
      (key): SubBlockConfig => ({
        id: key,
        title: key === 'enableSafetyChecker' ? 'Safety Checker' : 'Web Search',
        type: 'switch',
        defaultValue: key === 'enableSafetyChecker',
        mode: 'advanced',
        dependsOn: ['provider', 'model'],
        condition: modelCondition((values) => selectedImageModel(values)?.booleans?.[key]),
      })
    ),
    {
      id: 'seed',
      title: 'Seed',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Random by default',
      dependsOn: ['provider', 'model'],
      condition: modelCondition((values) => selectedImageModel(values)?.seed),
    },
    {
      id: 'apiKey',
      title: 'API Key',
      type: 'short-input',
      required: true,
      placeholder: 'Enter your provider API key',
      password: true,
      connectionDroppable: false,
      hideWhenHosted: true,
      condition: { field: 'provider', value: 'falai' },
    },
    {
      id: 'apiKey',
      title: 'API Key',
      type: 'short-input',
      required: true,
      placeholder: 'Enter your provider API key',
      password: true,
      connectionDroppable: false,
      condition: { field: 'provider', value: 'falai', not: true },
    },
  ],
  tools: {
    access: ['image_generate'],
    config: {
      tool: () => 'image_generate',
      params: (params) => {
        const provider = params.provider || 'openai'
        if (provider !== 'falai' && !params.apiKey) {
          throw new Error('API key is required')
        }
        if (!params.prompt) {
          throw new Error('Prompt is required')
        }
        const modelId =
          params.model || imageModelDefaults[provider as keyof typeof imageModelDefaults]
        const catalogModel = getImageModel(provider, modelId)
        const referenceImages = referenceImageInput(params.referenceImages)
        const withReferences = Boolean(referenceImages?.length)
        // Settings follow the endpoint the run calls. References on a model without image input
        // go through, for the request to reject by name.
        const model = getImageModelVariant(catalogModel, withReferences) ?? catalogModel
        const otherModel = getImageModelVariant(catalogModel, !withReferences)
        // Every setting is returned, unset ones as undefined: the executor merges these params
        // over the block's raw inputs, so an omitted setting would still reach the tool.
        const settings: Record<string, unknown> = {}
        for (const key of imageOptionFields) {
          const value = params[key]
          const option = model?.options?.[key]
          settings[key] =
            option &&
            value &&
            value !== 'default' &&
            !isStaleSetting(value, option, otherModel?.options?.[key])
              ? value
              : undefined
        }
        for (const key of ['enableSafetyChecker', 'enableWebSearch'] as const) {
          settings[key] =
            model?.booleans?.[key] && params[key] !== undefined && params[key] !== 'default'
              ? parseOptionalBooleanInput(params[key])
              : undefined
        }
        settings.seed =
          model?.seed && params.seed !== undefined && params.seed !== '' ? params.seed : undefined
        return {
          provider,
          model: modelId,
          prompt: params.prompt,
          apiKey: params.apiKey,
          ...settings,
          referenceImages: withReferences ? referenceImages : undefined,
        }
      },
    },
  },
  inputs: {
    provider: { type: 'string', description: 'Image generation provider' },
    prompt: {
      type: 'string',
      description: 'Image description, up to 4,000 characters. Some models have a lower limit.',
    },
    model: { type: 'string', description: 'Image generation model' },
    size: { type: 'string', description: 'Image size' },
    aspectRatio: { type: 'string', description: 'Image aspect ratio' },
    resolution: { type: 'string', description: 'Image resolution' },
    quality: { type: 'string', description: 'Image quality level' },
    background: { type: 'string', description: 'Background type' },
    outputFormat: { type: 'string', description: 'Output image format' },
    moderation: { type: 'string', description: 'Moderation level' },
    safetyTolerance: { type: 'string', description: 'Fal.ai safety tolerance' },
    thinkingLevel: { type: 'string', description: 'Fal.ai thinking level' },
    enableWebSearch: { type: 'boolean', description: 'Enable Fal.ai web search grounding' },
    enableSafetyChecker: { type: 'boolean', description: 'Enable Fal.ai safety checker' },
    seed: { type: 'number', description: 'Random seed when supported' },
    referenceImages: {
      type: 'array',
      description: 'Reference images for the model to edit or follow (canonical param)',
    },
    apiKey: { type: 'string', description: 'Provider API key' },
  },
  outputs: {
    content: { type: 'string', description: 'Generated image URL or identifier' },
    image: { type: 'file', description: 'Generated image file' },
    imageUrl: { type: 'string', description: 'Generated image URL' },
    provider: { type: 'string', description: 'Provider used' },
    model: { type: 'string', description: 'Model used' },
    metadata: { type: 'json', description: 'Generation metadata' },
  },
}
