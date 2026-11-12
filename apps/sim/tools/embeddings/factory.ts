import {
  BYOK_PROVIDER_IDS,
  DEFAULT_BEDROCK_EMBEDDING_MODEL,
  DEFAULT_MODEL_BY_PROVIDER,
} from '@/lib/embeddings/catalog'
import type { KeyedEmbeddingProvider } from '@/lib/embeddings/types'
import type { EmbeddingProvider } from '@/lib/internal/embeddings/schema'
import { getEmbeddingModelPricing } from '@/providers/models'
import type { EmbeddingsParams, EmbeddingsResponse } from '@/tools/embeddings/types'
import type { InternalToolConfig } from '@/tools/types'

/** Throttle applied only when a caller draws on Sim's hosted key pool. */
const HOSTED_KEY_RATE_LIMIT = {
  mode: 'per_request',
  requestsPerMinute: 100,
  burstMultiplier: 1,
} as const

interface EmbeddingToolBaseOptions {
  id: string
  name: string
  description: string
}

interface HostedEmbeddingToolOptions extends EmbeddingToolBaseOptions {
  provider: KeyedEmbeddingProvider
  envKeyPrefix: string
  defaultModel?: never
}

interface ExplicitKeyEmbeddingToolOptions extends EmbeddingToolBaseOptions {
  provider: Extract<EmbeddingProvider, 'openrouter'>
  envKeyPrefix?: never
  defaultModel: string
}

/**
 * Ollama runs on the deployment's own server and authenticates with nothing, so
 * it has neither a credential to collect nor a hosted key to meter. The model is
 * whatever the operator pulled, so there is no default either.
 */
interface LocalEmbeddingToolOptions extends EmbeddingToolBaseOptions {
  provider: Extract<EmbeddingProvider, 'ollama'>
  envKeyPrefix?: never
  defaultModel?: never
}

/**
 * Bedrock signs with AWS credentials in an AWS Region rather than an API key:
 * the caller's access keys, or on a self-hosted deployment its own AWS
 * credentials. There is no Sim-funded key to meter.
 */
interface AwsEmbeddingToolOptions extends EmbeddingToolBaseOptions {
  provider: Extract<EmbeddingProvider, 'bedrock'>
  envKeyPrefix?: never
  defaultModel?: never
}

type CreateEmbeddingToolOptions =
  | HostedEmbeddingToolOptions
  | ExplicitKeyEmbeddingToolOptions
  | LocalEmbeddingToolOptions
  | AwsEmbeddingToolOptions

/**
 * Builds a provider-specific embeddings tool. Every provider shares the same
 * params, operation, and output shape; only key resolution and the default
 * model differ, so they are produced from one definition rather than copied.
 */
export function createEmbeddingTool(
  options: CreateEmbeddingToolOptions
): InternalToolConfig<EmbeddingsParams, EmbeddingsResponse> {
  const { id, name, provider, description } = options
  const isKeyless = provider === 'ollama'
  const isAws = provider === 'bedrock'
  const defaultModel =
    provider === 'openrouter'
      ? options.defaultModel
      : isAws
        ? DEFAULT_BEDROCK_EMBEDDING_MODEL
        : isKeyless
          ? undefined
          : DEFAULT_MODEL_BY_PROVIDER[provider]
  /**
   * Sim-hosted catalog providers are billed per input token with no markup.
   * OpenRouter requires an explicit user key, Ollama takes none at all, and
   * Bedrock signs with AWS credentials, so none has a hosting config — and none
   * has a Sim-funded key to meter.
   */
  let hostingConfig: InternalToolConfig<EmbeddingsParams, EmbeddingsResponse>['hosting']
  if (provider !== 'openrouter' && provider !== 'ollama' && provider !== 'bedrock') {
    const hostedDefaultModel = DEFAULT_MODEL_BY_PROVIDER[provider]
    hostingConfig = {
      envKeyPrefix: options.envKeyPrefix,
      apiKeyParam: 'apiKey',
      byokProviderId: BYOK_PROVIDER_IDS[provider],
      pricing: {
        type: 'custom',
        getCost: (_params, output) => {
          const tokens = output.__embeddingTokens
          if (typeof tokens !== 'number' || Number.isNaN(tokens)) {
            throw new Error('Embedding response missing token usage')
          }
          const model = typeof output.model === 'string' ? output.model : hostedDefaultModel
          if (!model) throw new Error('Embedding response missing model')
          const pricing = getEmbeddingModelPricing(model)
          if (!pricing) {
            throw new Error(`No pricing configured for embedding model: ${model}`)
          }
          return {
            cost: (tokens * pricing.input) / 1_000_000,
            metadata: { model, totalTokens: tokens, inputPricePerMillion: pricing.input },
          }
        },
      },
      rateLimit: HOSTED_KEY_RATE_LIMIT,
    }
  }

  return {
    id,
    name,
    description,
    version: '1.0.0',
    effect: 'read',

    params: {
      input: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Text to embed, or an array of texts to embed in one call',
      },
      model: {
        type: 'string',
        required: defaultModel === undefined,
        visibility: 'user-only',
        description: isKeyless
          ? 'Embedding model pulled on the configured Ollama server'
          : 'Embedding model to use',
        ...(defaultModel !== undefined ? { default: defaultModel } : {}),
      },
      /**
       * Ollama's API accepts neither a task type nor a reduction, and its width
       * is read off the server rather than requested, so the keyless tool
       * declares neither — a parameter a tool ignores is worse than one it does
       * not offer.
       */
      ...(isKeyless || isAws
        ? {}
        : {
            taskType: {
              type: 'string' as const,
              required: false,
              visibility: 'user-only' as const,
              description:
                'What the embedding is for, when the model supports task conditioning: document, query, similarity, classification, or clustering',
            },
            dimensions: {
              type: 'number' as const,
              required: false,
              visibility: 'user-only' as const,
              description:
                'Output dimensions, when the model supports truncation. Defaults to native.',
            },
          }),
      ...(isKeyless || isAws
        ? {}
        : {
            apiKey: {
              type: 'string' as const,
              required: true,
              visibility: 'user-only' as const,
              description: 'API key for the selected embedding provider',
            },
          }),
      ...(isAws
        ? {
            dimensions: {
              type: 'number' as const,
              required: false,
              visibility: 'user-only' as const,
              description: 'Output dimensions: 1024 (default), 512, or 256',
            },
            bedrockAccessKeyId: {
              type: 'string' as const,
              required: false,
              visibility: 'user-only' as const,
              description:
                'AWS access key ID. Omit on a self-hosted deployment to use its own AWS credentials.',
            },
            bedrockSecretKey: {
              type: 'string' as const,
              required: false,
              visibility: 'user-only' as const,
              description: 'AWS secret access key, with the access key ID',
            },
            bedrockRegion: {
              type: 'string' as const,
              required: false,
              visibility: 'user-only' as const,
              description:
                "AWS Region for Bedrock. Defaults to the deployment's Bedrock Region (its GovCloud Region in GovCloud, else us-east-1).",
            },
          }
        : {}),
    },

    hosting: hostingConfig,

    operation: {
      /**
       * `input` is the only param that leaves as model-visible content, so a
       * secret interpolated into it is rewritten back to its placeholder before
       * the request is built. Declaring this moves the tool from never
       * projecting to projecting-or-failing-closed; it is inert on runs that
       * resolved no secrets, since the trace registry is absent there.
       */
      modelInput: {
        mode: 'project' as const,
        select: (params: EmbeddingsParams) => ({ input: params.input }),
      },
      input: (params: EmbeddingsParams) =>
        isAws
          ? {
              provider,
              model: params.model || defaultModel,
              input: params.input,
              dimensions: params.dimensions,
              bedrockAccessKeyId: params.bedrockAccessKeyId || undefined,
              bedrockSecretKey: params.bedrockSecretKey || undefined,
              bedrockRegion: params.bedrockRegion || undefined,
            }
          : {
              provider,
              apiKey: params.apiKey,
              model: params.model || defaultModel,
              input: params.input,
              taskType: params.taskType,
              dimensions: params.dimensions,
            },
    },

    transformResponse: async (response: Response) => {
      const data = (await response.json()) as {
        success?: boolean
        error?: string
        embeddings?: number[][]
        model?: string
        provider?: string
        dimensions?: number
        usage?: { prompt_tokens: number; total_tokens: number }
        __embeddingTokens?: number
      }

      if (!response.ok || data.success === false || data.error) {
        return {
          success: false,
          error: data.error || 'Embedding generation failed',
          output: {
            embeddings: [],
            model: data.model || '',
            provider: data.provider || provider,
            dimensions: 0,
            usage: { prompt_tokens: 0, total_tokens: 0 },
          },
        }
      }

      return {
        success: true,
        output: {
          embeddings: data.embeddings || [],
          model: data.model || '',
          provider: data.provider || provider,
          dimensions: data.dimensions ?? 0,
          usage: data.usage || { prompt_tokens: 0, total_tokens: 0 },
          __embeddingTokens: data.__embeddingTokens,
        },
      }
    },

    outputs: {
      embeddings: {
        type: 'json',
        description: 'Generated embedding vectors, one per input, in input order',
      },
      model: { type: 'string', description: 'Model used' },
      provider: { type: 'string', description: 'Provider used' },
      dimensions: { type: 'number', description: 'Dimensionality of each returned vector' },
      usage: {
        type: 'json',
        description: 'Token usage',
        properties: {
          prompt_tokens: { type: 'number', description: 'Tokens in the input' },
          total_tokens: { type: 'number', description: 'Total tokens billed' },
        },
      },
    },
  }
}
