import type { PersonalApiKeyScope } from '@sim/db/personal-api-key-scopes'
import { queryOptions } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  type ApiKey,
  listPersonalApiKeysContract,
  listWorkspaceApiKeysContract,
} from '@/lib/api/contracts/api-keys'

export type ApiKeyScope = 'combined' | 'personal' | 'workspace'

export interface CombinedApiKeysData {
  workspaceKeys: ApiKey[]
  personalKeys: ApiKey[]
  /** The scopes the viewer may put on a new personal key; empty where personal keys are not shown. */
  availableScopes: PersonalApiKeyScope[]
  /** Whether a personal General API key works in any workspace the viewer can reach. */
  generalApiUsable: boolean
}

export const apiKeysKeys = {
  all: ['apiKeys'] as const,
  workspaces: () => [...apiKeysKeys.all, 'workspace'] as const,
  workspace: (workspaceId: string) => [...apiKeysKeys.workspaces(), workspaceId] as const,
  personal: () => [...apiKeysKeys.all, 'personal'] as const,
  combineds: () => [...apiKeysKeys.all, 'combined'] as const,
  combined: (workspaceId: string) => [...apiKeysKeys.combineds(), workspaceId] as const,
}

const API_KEYS_COMBINED_STALE_TIME = 60 * 1000

async function fetchApiKeys(
  workspaceId: string,
  scope: ApiKeyScope,
  signal?: AbortSignal
): Promise<CombinedApiKeysData> {
  if (scope === 'personal') {
    const data = await requestJson(listPersonalApiKeysContract, { signal })
    return {
      workspaceKeys: [],
      personalKeys: data.keys,
      availableScopes: data.availableScopes,
      generalApiUsable: data.generalApiUsable,
    }
  }
  if (scope === 'workspace') {
    const data = await requestJson(listWorkspaceApiKeysContract, {
      params: { id: workspaceId },
      signal,
    })
    return {
      workspaceKeys: data.keys,
      personalKeys: [],
      availableScopes: [],
      generalApiUsable: false,
    }
  }

  const [workspaceData, personalData] = await Promise.all([
    requestJson(listWorkspaceApiKeysContract, { params: { id: workspaceId }, signal }),
    requestJson(listPersonalApiKeysContract, { signal }),
  ])
  return {
    workspaceKeys: workspaceData.keys,
    personalKeys: personalData.keys,
    availableScopes: personalData.availableScopes,
    generalApiUsable: personalData.generalApiUsable,
  }
}

export function apiKeysQueryOptions(workspaceId: string, scope: ApiKeyScope = 'combined') {
  return queryOptions({
    queryKey:
      scope === 'personal'
        ? apiKeysKeys.personal()
        : scope === 'workspace'
          ? apiKeysKeys.workspace(workspaceId)
          : apiKeysKeys.combined(workspaceId),
    queryFn: ({ signal }) => fetchApiKeys(workspaceId, scope, signal),
    retryOnMount: true,
    staleTime: API_KEYS_COMBINED_STALE_TIME,
  })
}
