import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { queryOptions, useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  getBaseProviderModelsContract,
  getBasetenProviderModelsContract,
  getFireworksProviderModelsContract,
  getLitellmProviderModelsContract,
  getOllamaCloudProviderModelsContract,
  getOllamaProviderModelsContract,
  getOpenRouterEmbeddingModelsContract,
  getOpenRouterProviderModelsContract,
  getScalewayProviderModelsContract,
  getTogetherProviderModelsContract,
  getVercelAIGatewayProviderModelsContract,
  getVllmProviderModelsContract,
  type ProviderModelsResponse,
} from '@/lib/api/contracts/providers'
import { refetchCatalogOnFocus } from '@/hooks/queries/utils/refetch-catalog-on-focus'
import type { ProviderName } from '@/stores/providers'

type ProviderModelSource = ProviderName | 'openrouter-embeddings'

interface UseProviderModelsOptions {
  enabled?: boolean
}

interface ProviderModelList {
  provider: ProviderName
  models: string[]
}

const logger = createLogger('ProviderModelsQuery')

const PROVIDER_MODELS_STALE_TIME = 5 * 60 * 1000

export const providerKeys = {
  all: ['provider-models'] as const,
  lists: () => [...providerKeys.all, 'list'] as const,
  provider: (provider: string) => [...providerKeys.lists(), provider] as const,
  list: (provider: string, workspaceId?: string) =>
    [...providerKeys.lists(), provider, workspaceId ?? ''] as const,
}

async function fetchProviderModels(
  provider: ProviderModelSource,
  signal?: AbortSignal,
  workspaceId?: string
): Promise<ProviderModelsResponse> {
  try {
    const data = await requestProviderModels(provider, signal, workspaceId)
    const models: string[] = Array.isArray(data.models) ? data.models : []
    const uniqueModels = provider.startsWith('openrouter') ? Array.from(new Set(models)) : models

    return {
      models: uniqueModels,
      modelInfo: data.modelInfo,
    }
  } catch (error) {
    logger.warn(`Failed to fetch ${provider} models`, {
      error: getErrorMessage(error, 'Unknown error'),
    })
    throw error
  }
}

async function requestProviderModels(
  provider: ProviderModelSource,
  signal?: AbortSignal,
  workspaceId?: string
): Promise<ProviderModelsResponse> {
  switch (provider) {
    case 'base':
      return requestJson(getBaseProviderModelsContract, { signal })
    case 'ollama':
      return requestJson(getOllamaProviderModelsContract, { signal })
    case 'ollama-cloud':
      return requestJson(getOllamaCloudProviderModelsContract, {
        query: { workspaceId },
        signal,
      })
    case 'vllm':
      return requestJson(getVllmProviderModelsContract, { signal })
    case 'litellm':
      return requestJson(getLitellmProviderModelsContract, {
        query: { workspaceId },
        signal,
      })
    case 'openrouter':
      return requestJson(getOpenRouterProviderModelsContract, { signal })
    case 'openrouter-embeddings':
      return requestJson(getOpenRouterEmbeddingModelsContract, { signal })
    case 'fireworks':
      return requestJson(getFireworksProviderModelsContract, {
        query: { workspaceId },
        signal,
      })
    case 'together':
      return requestJson(getTogetherProviderModelsContract, {
        query: { workspaceId },
        signal,
      })
    case 'baseten':
      return requestJson(getBasetenProviderModelsContract, {
        query: { workspaceId },
        signal,
      })
    case 'vercel-ai-gateway':
      return requestJson(getVercelAIGatewayProviderModelsContract, {
        query: { workspaceId },
        signal,
      })
    case 'scaleway':
      return requestJson(getScalewayProviderModelsContract, {
        query: { workspaceId },
        signal,
      })
  }
}

function providerModelsQueryOptions(provider: ProviderModelSource, workspaceId?: string) {
  return queryOptions({
    queryKey: providerKeys.list(provider, workspaceId),
    queryFn: ({ signal }) => fetchProviderModels(provider, signal, workspaceId),
    staleTime: PROVIDER_MODELS_STALE_TIME,
    refetchOnWindowFocus: refetchCatalogOnFocus,
  })
}

export function useProviderModels(
  provider: ProviderModelSource,
  workspaceId?: string,
  options?: UseProviderModelsOptions
) {
  return useQuery({
    ...providerModelsQueryOptions(provider, workspaceId),
    enabled: options?.enabled ?? true,
  })
}

function combineProviderModelLists(results: UseQueryResult<ProviderModelList>[]) {
  return results.flatMap((result) => (result.data ? [result.data] : []))
}

/** Fetches multiple provider catalogs with the shared workspace-scoped query cache. */
export function useProviderModelLists(
  providers: readonly ProviderName[],
  workspaceId?: string,
  options?: UseProviderModelsOptions
) {
  return useQueries({
    queries: providers.map((provider) => ({
      ...providerModelsQueryOptions(provider, workspaceId),
      enabled: options?.enabled ?? true,
      select: (data: ProviderModelsResponse): ProviderModelList => ({
        provider,
        models: data.models,
      }),
    })),
    combine: combineProviderModelLists,
  })
}
