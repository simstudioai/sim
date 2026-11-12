import { EmbeddingsIcon } from '@/components/icons'
/**
 * Imported from the catalog module directly rather than the `@/lib/embeddings`
 * barrel: the barrel re-exports the client, which reaches BYOK key lookup and
 * `@sim/db`. Block configs are bundled for the browser, so only the pure
 * catalog data may cross this boundary.
 */
import {
  DEFAULT_BEDROCK_EMBEDDING_MODEL,
  DEFAULT_MODEL_BY_PROVIDER,
  EMBEDDING_CATALOG_PROVIDERS,
  EMBEDDING_MODELS,
  getModelsForProvider,
} from '@/lib/embeddings/catalog'
import {
  DEFAULT_OPENROUTER_EMBEDDING_MODEL,
  normalizeOpenRouterEmbeddingModelId,
} from '@/lib/embeddings/openrouter-models'
import type { EmbeddingTaskType } from '@/lib/embeddings/types'
import type { BlockConfig, SubBlockConfig } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'

export const EMBEDDING_BLOCK_PROVIDERS = [
  ...EMBEDDING_CATALOG_PROVIDERS,
  'bedrock',
  'openrouter',
  'ollama',
] as const

type EmbeddingBlockProvider = (typeof EMBEDDING_BLOCK_PROVIDERS)[number]

const TOOL_ID_BY_PROVIDER: Record<EmbeddingBlockProvider, string> = {
  openai: 'embeddings_openai',
  openrouter: 'embeddings_openrouter',
  gemini: 'embeddings_gemini',
  cohere: 'embeddings_cohere',
  mistral: 'embeddings_mistral',
  voyage: 'embeddings_voyage',
  ollama: 'embeddings_ollama',
  bedrock: 'embeddings_bedrock',
}

const PROVIDER_LABELS: Record<EmbeddingBlockProvider, string> = {
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  gemini: 'Google Gemini',
  cohere: 'Cohere',
  mistral: 'Mistral',
  voyage: 'Voyage AI',
  ollama: 'Ollama',
  bedrock: 'AWS Bedrock',
}

/** Providers whose models are the deployment's to install, not Sim's to catalogue. */
const KEYLESS_PROVIDERS = ['ollama'] as const satisfies readonly EmbeddingBlockProvider[]

/**
 * Explicit `undefined`s, not omissions: the executor merges a provider's params
 * over the saved inputs, so AWS keys saved while Bedrock was selected would
 * otherwise ride along into another provider's request.
 */
const CLEARED_BEDROCK_PARAMS = {
  bedrockAccessKeyId: undefined,
  bedrockSecretKey: undefined,
  bedrockRegion: undefined,
} as const

const TASK_TYPE_LABELS: Record<EmbeddingTaskType, string> = {
  document: 'Document',
  query: 'Query',
  similarity: 'Semantic Similarity',
  classification: 'Classification',
  clustering: 'Clustering',
}

/**
 * Dropdowns are derived from the catalog rather than hand-copied, so adding a
 * catalog model cannot leave this block stale. Every variant shares one
 * sub-block id, so each is scoped by a `condition` naming the provider.
 */
const MODEL_SUB_BLOCKS: SubBlockConfig[] = EMBEDDING_CATALOG_PROVIDERS.map((provider) => {
  const defaultModel = DEFAULT_MODEL_BY_PROVIDER[provider]
  const options = getModelsForProvider(provider).map((id) => ({
    label: EMBEDDING_MODELS[id].label,
    id,
  }))
  const condition = { field: 'provider', value: provider }
  /**
   * A provider with no default model must not have one picked for the user: a
   * dropdown selects its first option on its own, so this is a combobox whose
   * `emptyIsValid` suppresses that, left empty until a model is chosen.
   */
  if (!defaultModel) {
    return {
      id: 'model',
      title: 'Model',
      type: 'combobox',
      options,
      placeholder: 'Select a model',
      required: true,
      emptyIsValid: true,
      condition,
      dependsOn: ['provider'],
    }
  }
  return {
    id: 'model',
    title: 'Model',
    type: 'dropdown',
    options,
    value: () => defaultModel,
    condition,
    dependsOn: ['provider'],
  }
})

MODEL_SUB_BLOCKS.push({
  id: 'model',
  title: 'Model',
  type: 'dropdown',
  options: getModelsForProvider('bedrock').map((id) => ({ label: EMBEDDING_MODELS[id].label, id })),
  value: () => DEFAULT_BEDROCK_EMBEDDING_MODEL,
  condition: { field: 'provider', value: 'bedrock' },
  dependsOn: ['provider'],
})

MODEL_SUB_BLOCKS.push({
  id: 'model',
  title: 'Model',
  type: 'combobox',
  selectorKey: 'providers.openrouterEmbeddingModels',
  value: () => DEFAULT_OPENROUTER_EMBEDDING_MODEL,
  condition: { field: 'provider', value: 'openrouter' },
  dependsOn: ['provider'],
})

/**
 * Ollama's catalog is whatever the operator pulled onto their own server, so the
 * list is read from it at open time rather than declared here, and there is no
 * default to pre-select. Each option carries the width the model emits, because
 * that is the one thing a user has to match when the same base is also indexed
 * by a knowledge base.
 */
MODEL_SUB_BLOCKS.push({
  id: 'model',
  title: 'Model',
  type: 'combobox',
  selectorKey: 'providers.ollamaEmbeddingModels',
  placeholder: 'Select a model on your Ollama server',
  required: true,
  /**
   * Suppresses the combobox's auto-select-first-option behaviour. Without it,
   * opening the block persists whichever model the server happens to list
   * first — and since each one emits a different width, that is a silent wrong
   * answer rather than a harmless default. `required` still stands: the user
   * must choose, they just are not chosen for.
   */
  emptyIsValid: true,
  condition: { field: 'provider', value: 'ollama' },
  dependsOn: ['provider'],
})

/**
 * Task-type and dimension dropdowns, which are per-model rather than
 * per-provider: the `condition` names both, and a model contributes a dropdown
 * only for the capabilities the catalog says it has.
 */
const CAPABILITY_SUB_BLOCKS: SubBlockConfig[] = Object.entries(EMBEDDING_MODELS).flatMap(
  ([model, info]) => {
    return [info.provider].flatMap((provider) => {
      const scope = { field: 'provider', value: provider, and: { field: 'model', value: model } }
      const subBlocks: SubBlockConfig[] = []

      if (info.supportedTaskTypes) {
        subBlocks.push({
          id: 'taskType',
          title: 'Task Type',
          type: 'dropdown',
          options: info.supportedTaskTypes.map((task) => ({
            label: TASK_TYPE_LABELS[task],
            id: task,
          })),
          value: () => 'document',
          condition: scope,
          dependsOn: ['provider', 'model'],
        })
      }

      if (info.supportedDimensions) {
        subBlocks.push({
          id: 'dimensions',
          title: 'Dimensions',
          type: 'dropdown',
          options: info.supportedDimensions.map((size) => ({
            label: size === info.nativeDimensions ? `${size} (default)` : String(size),
            id: String(size),
          })),
          value: () => String(info.nativeDimensions),
          condition: scope,
          dependsOn: ['provider', 'model'],
        })
      }

      return subBlocks
    })
  }
)

export const EmbeddingsBlock: BlockConfig = {
  type: 'embeddings',
  name: 'Embeddings',
  description: 'Generate embeddings',
  authMode: AuthMode.ApiKey,
  longDescription:
    'Turn text into embedding vectors for semantic search, clustering, and similarity. Supports OpenAI, OpenRouter, Google Gemini, Cohere, Mistral, Voyage AI, and AWS Bedrock embedding models, plus embedding models on a self-hosted Ollama.',
  category: 'blocks',
  integrationType: IntegrationType.AI,
  docsLink: 'https://docs.sim.ai/integrations/embeddings',
  bgColor: '#7B4DFF',
  icon: EmbeddingsIcon,
  canvasPresentation: {
    defaultTitle: 'Embeddings',
    sentences: {
      /* Anchored on `input`: it is the one required field every provider shows.
         `model` is scoped by a per-provider `condition`, so it carries the
         clause but cannot be what keeps the sentence on the card. */
      default: [
        { text: 'Embed', field: 'input', core: true },
        { text: 'with', field: 'model' },
      ],
    },
  },
  subBlocks: [
    {
      id: 'input',
      title: 'Input Text',
      type: 'long-input',
      placeholder: 'Enter text to generate embeddings for',
      required: true,
    },
    {
      id: 'provider',
      title: 'Provider',
      type: 'dropdown',
      options: EMBEDDING_BLOCK_PROVIDERS.map((provider) => ({
        label: PROVIDER_LABELS[provider],
        id: provider,
      })),
      commandSearchable: true,
      value: () => 'openai',
    },
    ...MODEL_SUB_BLOCKS,
    ...CAPABILITY_SUB_BLOCKS,
    /**
     * Sim stocks a hosted key for each catalog provider, so none of those
     * fields needs the user to supply one on hosted Sim. OpenRouter is always
     * explicit BYOK for this block.
     */
    {
      id: 'apiKey',
      title: 'API Key',
      type: 'short-input',
      placeholder: 'Enter your provider API key',
      password: true,
      required: true,
      condition: {
        field: 'provider',
        value: [...KEYLESS_PROVIDERS, 'bedrock', 'openrouter'],
        not: true,
      },
      connectionDroppable: false,
      hideWhenHosted: true,
    },
    {
      id: 'openRouterApiKey',
      title: 'OpenRouter API Key',
      type: 'short-input',
      placeholder: 'Enter your OpenRouter API key',
      password: true,
      required: true,
      condition: { field: 'provider', value: 'openrouter' },
      connectionDroppable: false,
    },
    /**
     * The same ids the agent block's Bedrock fields use. Hidden while empty when
     * the deployment lends its own AWS credentials (an IAM role in GovCloud, for
     * one), and then the call needs no keys; keys a block holds still sign.
     */
    {
      id: 'bedrockAccessKeyId',
      title: 'AWS Access Key ID',
      type: 'short-input',
      password: true,
      placeholder: 'Enter your AWS Access Key ID',
      connectionDroppable: false,
      required: true,
      hideWhenDeploymentSupplies: 'bedrockDeploymentCredentials',
      condition: { field: 'provider', value: 'bedrock' },
    },
    {
      id: 'bedrockSecretKey',
      title: 'AWS Secret Access Key',
      type: 'short-input',
      password: true,
      placeholder: 'Enter your AWS Secret Access Key',
      connectionDroppable: false,
      required: true,
      hideWhenDeploymentSupplies: 'bedrockDeploymentCredentials',
      condition: { field: 'provider', value: 'bedrock' },
    },
    {
      id: 'bedrockRegion',
      title: 'AWS Region',
      type: 'short-input',
      placeholder: 'Defaults to the deployment Region',
      connectionDroppable: false,
      condition: { field: 'provider', value: 'bedrock' },
    },
  ],
  tools: {
    access: [
      'embeddings_openai',
      'embeddings_openrouter',
      'embeddings_gemini',
      'embeddings_cohere',
      'embeddings_mistral',
      'embeddings_voyage',
      'embeddings_ollama',
      'embeddings_bedrock',
    ],
    config: {
      /**
       * Runs at serialization, before variable resolution, so this only ever
       * does plain lookups — never coercion, which would destroy dynamic
       * `<Block.output>` references.
       */
      tool: (params) => {
        const provider = (params.provider as EmbeddingBlockProvider | undefined) ?? 'openai'
        const toolId = TOOL_ID_BY_PROVIDER[provider]
        if (!toolId) throw new Error(`Unsupported embedding provider: ${String(params.provider)}`)
        return toolId
      },
      /**
       * Every per-provider dropdown shares one subblock id (`model`,
       * `taskType`, `dimensions`) and nothing clears a stored value when its
       * `dependsOn` fields change, so a choice made for one provider or model
       * outlives a switch away from it.
       *
       * Each stale field is therefore rewritten to an explicit `undefined`
       * rather than omitted. The generic handler merges this result over the
       * original inputs (`{ ...inputs, ...transformedParams }`), so an omitted
       * key leaves the stale value untouched — only an explicit `undefined`
       * overrides it.
       */
      params: (params) => {
        const provider = (params.provider as EmbeddingBlockProvider) || 'openai'
        if (!params.input) {
          throw new Error('Input text is required')
        }

        /**
         * Ollama takes no credential and offers no task or dimension
         * conditioning, so a value stored under a previous provider is cleared
         * rather than forwarded. The model is passed as the bare name the
         * server lists; the routing prefix is added server-side.
         */
        if (provider === 'ollama') {
          const model = typeof params.model === 'string' ? params.model.trim() : ''
          if (!model) {
            throw new Error('An Ollama embedding model is required')
          }
          return {
            input: params.input,
            model,
            /**
             * Explicitly cleared, not omitted: the executor merges this over the
             * saved inputs, so an omitted key leaves the previous provider's
             * credential in place and serializes it into a request that has no
             * use for one.
             */
            apiKey: undefined,
            openRouterApiKey: undefined,
            taskType: undefined,
            dimensions: undefined,
            ...CLEARED_BEDROCK_PARAMS,
          }
        }

        /**
         * Bedrock signs with AWS credentials, so the other providers' keys are
         * cleared and the AWS fields forwarded. Titan has no task conditioning.
         */
        if (provider === 'bedrock') {
          const savedModel = params.model as string | undefined
          const model =
            savedModel && EMBEDDING_MODELS[savedModel]?.provider === 'bedrock'
              ? savedModel
              : DEFAULT_BEDROCK_EMBEDDING_MODEL
          const requested =
            params.dimensions !== undefined && params.dimensions !== ''
              ? Number(params.dimensions)
              : undefined
          return {
            input: params.input,
            model,
            apiKey: undefined,
            openRouterApiKey: undefined,
            taskType: undefined,
            dimensions:
              requested !== undefined &&
              EMBEDDING_MODELS[model]?.supportedDimensions?.includes(requested)
                ? requested
                : undefined,
            bedrockAccessKeyId: params.bedrockAccessKeyId,
            bedrockSecretKey: params.bedrockSecretKey,
            bedrockRegion: params.bedrockRegion,
          }
        }

        if (provider === 'openrouter') {
          if (typeof params.openRouterApiKey !== 'string' || !params.openRouterApiKey.trim()) {
            throw new Error('OpenRouter API key is required')
          }
          const savedModel =
            typeof params.model === 'string' && params.model ? params.model : undefined
          const savedCatalogProvider = savedModel
            ? EMBEDDING_MODELS[savedModel]?.provider
            : undefined
          const model = normalizeOpenRouterEmbeddingModelId(
            savedCatalogProvider && savedCatalogProvider !== 'openai'
              ? DEFAULT_OPENROUTER_EMBEDDING_MODEL
              : (savedModel ?? DEFAULT_OPENROUTER_EMBEDDING_MODEL)
          )
          return {
            apiKey: params.openRouterApiKey,
            input: params.input,
            model,
            taskType: undefined,
            dimensions: undefined,
            ...CLEARED_BEDROCK_PARAMS,
          }
        }

        const catalogProvider = provider

        /** A model saved under a previous provider must not survive the switch. */
        const savedModel = params.model as string | undefined
        const model =
          savedModel && EMBEDDING_MODELS[savedModel]?.provider === catalogProvider
            ? savedModel
            : DEFAULT_MODEL_BY_PROVIDER[catalogProvider]
        if (!model) throw new Error(`A ${PROVIDER_LABELS[catalogProvider]} model is required`)

        const info = EMBEDDING_MODELS[model]
        const requested =
          params.dimensions !== undefined && params.dimensions !== ''
            ? Number(params.dimensions)
            : undefined
        const dimensions =
          requested !== undefined &&
          !Number.isNaN(requested) &&
          info?.supportedDimensions?.includes(requested)
            ? requested
            : undefined
        const taskType =
          params.taskType &&
          info?.supportedTaskTypes?.includes(params.taskType as EmbeddingTaskType)
            ? (params.taskType as EmbeddingTaskType)
            : undefined

        return {
          apiKey: params.apiKey,
          input: params.input,
          model,
          taskType,
          dimensions,
          ...CLEARED_BEDROCK_PARAMS,
        }
      },
    },
  },
  inputs: {
    input: { type: 'string', description: 'Text to embed, or an array of texts' },
    provider: { type: 'string', description: 'Embedding provider' },
    model: { type: 'string', description: 'Embedding model' },
    taskType: { type: 'string', description: 'What the embedding will be used for' },
    dimensions: { type: 'number', description: 'Output vector dimensions' },
    apiKey: { type: 'string', description: 'Provider API key' },
    openRouterApiKey: {
      type: 'string',
      description: 'OpenRouter API key',
    },
    bedrockAccessKeyId: { type: 'string', description: 'AWS access key ID for Bedrock' },
    bedrockSecretKey: { type: 'string', description: 'AWS secret access key for Bedrock' },
    bedrockRegion: { type: 'string', description: 'AWS Region for Bedrock' },
  },
  outputs: {
    embeddings: { type: 'json', description: 'Generated embeddings' },
    model: { type: 'string', description: 'Model used' },
    provider: { type: 'string', description: 'Provider used' },
    dimensions: { type: 'number', description: 'Dimensionality of each vector' },
    usage: { type: 'json', description: 'Token usage' },
  },
}

export { TOOL_ID_BY_PROVIDER }
