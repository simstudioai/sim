import type { SessionPrincipal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { getBYOKKey } from '@/lib/api-key/byok'
import { resolveScalewayBaseUrl } from '@/lib/api-key/scaleway-project'
import {
  basetenUpstreamResponseSchema,
  fireworksUpstreamResponseSchema,
  ollamaUpstreamResponseSchema,
  providerModelsResponseSchema,
  scalewayUpstreamResponseSchema,
  togetherUpstreamResponseSchema,
  vercelAIGatewayUpstreamResponseSchema,
} from '@/lib/api/contracts/providers'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { env } from '@/lib/core/config/env'
import { isHosted } from '@/lib/core/config/env-flags'
import { scopedOutboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  createPinnedFetchWithDispatcher,
  validateUrlWithDNS,
} from '@/lib/core/security/input-validation.server'
import { providerModelOperations } from '@/lib/provider-models/application/operations'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import { toFireworksCatalogModelId } from '@/providers/fireworks/utils'
import { getStaticProviderModels } from '@/providers/models'
import {
  listConfiguredSelfHostedModels,
  listOpenAICompatibleModels,
} from '@/providers/openai-compat/model-list'
import { filterBlacklistedModels } from '@/providers/utils'

const logger = createLogger('ProviderModelsList')

/** Together's catalog includes non-text models; only chat models work with chat completions. */
const TOGETHER_NON_CHAT_MODEL_TYPES = new Set([
  'image',
  'video',
  'audio',
  'transcribe',
  'embedding',
  'moderation',
  'rerank',
])

/** Scaleway's list carries no model type, so its embedding and speech-to-text models are matched by name. */
const SCALEWAY_NON_CHAT_MODEL = /^(whisper|bge)-|embedding/i

interface ModelCatalogSource {
  url: string
  /** The list's URL for the base URL stored with the workspace's key, for a provider that has one. */
  storedUrl?(baseUrl: string): string
  /** Sim's own key, used when the workspace has none; absent for a BYOK-only provider. */
  platformKey(): string | undefined
  /** Upstream body to provider-prefixed model ids. */
  parse(body: unknown): string[]
}

const MODEL_CATALOGS = {
  baseten: {
    url: 'https://inference.baseten.co/v1/models',
    /** BYOK-only on hosted Sim (see `getApiKeyWithBYOK`), so its key never lists the catalog there. */
    platformKey: () => (isHosted ? undefined : env.BASETEN_API_KEY),
    parse: (body) =>
      basetenUpstreamResponseSchema.parse(body).data.map((model) => `baseten/${model.id}`),
  },
  fireworks: {
    url: 'https://api.fireworks.ai/inference/v1/models',
    /**
     * On hosted Sim the platform key serves only the static hosted Fireworks catalog, not a
     * workspace credential: enumerating the whole Fireworks catalog from it would offer every serverless
     * model as selectable when no key can actually run it (`getApiKeyWithBYOK` serves the platform
     * key to catalog models only).
     */
    platformKey: () => (isHosted ? undefined : env.FIREWORKS_API_KEY),
    parse: (body) =>
      fireworksUpstreamResponseSchema
        .parse(body)
        .data.map((model) => toFireworksCatalogModelId(model.id)),
  },
  together: {
    url: 'https://api.together.ai/v1/models',
    /** BYOK-only on hosted Sim (see `getApiKeyWithBYOK`), so its key never lists the catalog there. */
    platformKey: () => (isHosted ? undefined : env.TOGETHER_API_KEY),
    parse: (body) =>
      togetherUpstreamResponseSchema
        .parse(body)
        .filter((model) => !model.type || !TOGETHER_NON_CHAT_MODEL_TYPES.has(model.type))
        .map((model) => `together/${model.id}`),
  },
  /** BYOK-only: Sim never supplies a hosted key and never bills usage. */
  'ollama-cloud': {
    url: 'https://ollama.com/api/tags',
    platformKey: () => undefined,
    parse: (body) =>
      ollamaUpstreamResponseSchema.parse(body).models.map((model) => `ollama-cloud/${model.name}`),
  },
  /**
   * BYOK-only: Sim never supplies a hosted key and never bills usage. Lists chat models only; the
   * gateway refuses its `-batch` ids, also typed `language`, outside the Batch API.
   */
  'vercel-ai-gateway': {
    url: 'https://ai-gateway.vercel.sh/v1/models',
    platformKey: () => undefined,
    parse: (body) =>
      vercelAIGatewayUpstreamResponseSchema
        .parse(body)
        .data.filter((model) => model.type === 'language' && !model.id.endsWith('-batch'))
        .map((model) => `vercel-ai-gateway/${model.id}`),
  },
  /** BYOK-only: Sim never supplies a hosted key and never bills usage. */
  scaleway: {
    url: 'https://api.scaleway.ai/v1/models',
    storedUrl: (baseUrl) => `${resolveScalewayBaseUrl(baseUrl)}/models`,
    platformKey: () => undefined,
    parse: (body) =>
      scalewayUpstreamResponseSchema
        .parse(body)
        .data.filter((model) => !SCALEWAY_NON_CHAT_MODEL.test(model.id))
        .map((model) => `scaleway/${model.id}`),
  },
} as const satisfies Record<string, ModelCatalogSource>

type ModelCatalogProvider = keyof typeof MODEL_CATALOGS

/**
 * Reads a provider's model catalog with `apiKey`. Every failure is logged and answers an empty
 * list, so the model picker degrades instead of erroring.
 */
async function fetchModelCatalog(
  provider: ModelCatalogProvider,
  apiKey: string | undefined,
  fetchImpl: typeof fetch,
  storedBaseUrl?: string | null
): Promise<string[]> {
  if (!apiKey) {
    logger.info('No provider API key available, returning empty models', { provider })
    return []
  }
  const source: ModelCatalogSource = MODEL_CATALOGS[provider]
  try {
    const url = (storedBaseUrl && source.storedUrl?.(storedBaseUrl)) || source.url
    const response = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      cache: 'no-store',
    })
    if (!response.ok) {
      logger.warn('Failed to fetch provider models', {
        provider,
        status: response.status,
        statusText: response.statusText,
      })
      return []
    }
    const uniqueModels = Array.from(new Set(source.parse(await response.json())))
    const { models } = providerModelsResponseSchema.parse({
      models: filterBlacklistedModels(uniqueModels),
    })
    logger.info('Successfully fetched provider models', {
      provider,
      count: models.length,
      filtered: uniqueModels.length - models.length,
    })
    return models
  } catch (error) {
    logger.error('Error fetching provider models', {
      provider,
      error: getErrorMessage(error, 'Unknown error'),
    })
    return []
  }
}

/**
 * Lists a provider's models for a workspace member: the workspace's BYOK key when it has one,
 * otherwise Sim's key, sent through the workspace organization's outbound route.
 */
const listWorkspaceProviderModels = defineAuthorizedWorkspaceUseCase({
  operation: providerModelOperations.list,
  resolveContext: ({ input }: { input: { provider: ModelCatalogProvider; workspaceId: string } }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: {},
  execute: async ({ input, context }) => {
    const byok = await getBYOKKey(context.workspaceId, input.provider)
    const apiKey = byok?.apiKey ?? MODEL_CATALOGS[input.provider].platformKey()
    return fetchModelCatalog(input.provider, apiKey, scopedOutboundFetch, byok?.baseUrl)
  },
})

/** Whether the workspace is missing or the caller is outside it; either reads the platform catalog. */
function isOutsideWorkspace(error: unknown): boolean {
  return (
    error instanceof OrchestrationError &&
    (error.code === 'not_found' || error.code === 'forbidden')
  )
}

/**
 * The provider's static catalog entries, then the discovered ids they do not already cover. The
 * static entries are listed whether or not a key can read the upstream catalog, the same way a
 * static provider's models always list.
 */
function withStaticCatalog(provider: ModelCatalogProvider, discovered: string[]): string[] {
  const staticIds = filterBlacklistedModels(
    getStaticProviderModels(provider).map((model) => model.id)
  )
  const listed = new Set(staticIds.map((id) => id.toLowerCase()))
  return [...staticIds, ...discovered.filter((id) => !listed.has(id.toLowerCase()))]
}

/**
 * The models a provider offers to the caller. A signed-in workspace member reads them with the
 * workspace's key through its egress route; anyone else gets Sim's own catalog, read directly.
 */
export async function listProviderModels(
  provider: ModelCatalogProvider,
  { principal, workspaceId }: { principal: SessionPrincipal | null; workspaceId?: string }
): Promise<string[]> {
  if (principal && workspaceId) {
    try {
      const discovered = await listWorkspaceProviderModels.execute({
        principal,
        input: { provider, workspaceId },
      })
      return withStaticCatalog(provider, discovered)
    } catch (error) {
      if (!isOutsideWorkspace(error)) throw error
    }
  }
  const discovered = await fetchModelCatalog(
    provider,
    MODEL_CATALOGS[provider].platformKey(),
    // egress-direct: no authorized workspace, so a platform request made with Sim's own key
    fetch
  )
  return withStaticCatalog(provider, discovered)
}

/** Caps a workspace server's `/models` body, which Sim does not control. */
const STORED_ENDPOINT_MAX_RESPONSE_BYTES = 5 * 1024 * 1024
/** Bounds the whole `/models` exchange, body included, so a stalled server lists nothing. */
const STORED_ENDPOINT_LIST_TIMEOUT_MS = 10_000

/**
 * Lists the models a workspace's stored LiteLLM endpoint serves, validated and pinned like a
 * request to it. Every failure lists nothing.
 */
async function listStoredEndpointModels(baseUrl: string, apiKey: string): Promise<string[]> {
  const validation = await validateUrlWithDNS(baseUrl, 'LiteLLM endpoint', 'selfHostedService')
  if (!validation.isValid) {
    logger.warn('Refused the stored LiteLLM endpoint', { error: validation.error })
    return []
  }
  const pinned = createPinnedFetchWithDispatcher(validation.resolvedIP, {
    profile: 'selfHostedService',
    maxResponseSize: STORED_ENDPOINT_MAX_RESPONSE_BYTES,
  })
  try {
    const models = await listOpenAICompatibleModels({
      baseUrl,
      apiKey: apiKey || undefined,
      prefix: 'litellm/',
      init: { cache: 'no-store', signal: AbortSignal.timeout(STORED_ENDPOINT_LIST_TIMEOUT_MS) },
      fetchImpl: pinned.fetch,
    })
    return models ?? []
  } catch (error) {
    logger.warn('Failed to list models from the stored LiteLLM endpoint', {
      error: getErrorMessage(error, 'Unknown error'),
    })
    return []
  } finally {
    void pinned.dispatcher.close().catch(() => {})
  }
}

/**
 * Lists LiteLLM models from a workspace member's stored endpoint. Answers null when the workspace
 * (or its organization) has no LiteLLM entry, so the caller falls back to the deployment's server.
 */
const listWorkspaceLitellmModels = defineAuthorizedWorkspaceUseCase({
  operation: providerModelOperations.list,
  resolveContext: ({ input }: { input: { workspaceId: string } }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: {},
  execute: async ({ context }): Promise<string[] | null> => {
    const byok = await getBYOKKey(context.workspaceId, 'litellm')
    if (!byok?.baseUrl) return null
    return listStoredEndpointModels(byok.baseUrl, byok.apiKey)
  },
})

/**
 * The LiteLLM models offered to the caller: a signed-in member reads the workspace's stored
 * endpoint when it has one; anyone else, or a workspace without one, reads the deployment's
 * `LITELLM_BASE_URL` server. Never throws: any failure lists nothing.
 */
export async function listLitellmModels({
  principal,
  workspaceId,
}: {
  principal: SessionPrincipal | null
  workspaceId?: string
}): Promise<string[]> {
  if (principal && workspaceId) {
    try {
      const models = await listWorkspaceLitellmModels.execute({ principal, input: { workspaceId } })
      if (models) return filterBlacklistedModels(models)
    } catch (error) {
      if (!isOutsideWorkspace(error)) {
        logger.error('Failed to list workspace LiteLLM models', {
          error: getErrorMessage(error, 'Unknown error'),
        })
        return []
      }
    }
  }
  const models = await listConfiguredSelfHostedModels(
    'litellm',
    env.LITELLM_BASE_URL,
    env.LITELLM_API_KEY
  )
  return filterBlacklistedModels(models)
}
