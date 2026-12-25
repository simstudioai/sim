import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import type { ContractBodyInput } from '@/lib/api/contracts'
import {
  createPersonalApiKeyContract,
  createWorkspaceApiKeyContract,
  deletePersonalApiKeyContract,
  deleteWorkspaceApiKeyContract,
} from '@/lib/api/contracts'
import { type ApiKeyScope, apiKeysKeys, apiKeysQueryOptions } from '@/hooks/queries/api-key-list'
import { permissionGroupKeys } from '@/hooks/queries/utils/permission-group-keys'

interface UseApiKeysOptions {
  enabled?: boolean
}

/**
 * Hook to fetch API keys for the requested settings plane.
 */
export function useApiKeys(
  workspaceId: string,
  scope: ApiKeyScope = 'combined',
  options?: UseApiKeysOptions
) {
  return useQuery({
    ...apiKeysQueryOptions(workspaceId, scope),
    enabled: (scope === 'personal' || !!workspaceId) && (options?.enabled ?? true),
  })
}

/**
 * Create API key mutation params
 */
type CreateApiKeyParams =
  | ({ workspaceId: string; keyType: 'workspace' } & ContractBodyInput<
      typeof createWorkspaceApiKeyContract
    >)
  | ({ keyType: 'personal' } & ContractBodyInput<typeof createPersonalApiKeyContract>)

/**
 * Hook to create a new API key
 */
export function useCreateApiKey() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (params: CreateApiKeyParams) => {
      if (params.keyType === 'workspace') {
        const { workspaceId, name, source, access, expiresAt } = params
        return requestJson(createWorkspaceApiKeyContract, {
          params: { id: workspaceId },
          body: { name, source, access, expiresAt },
        })
      }

      const { name, access, scopes, expiresAt } = params
      return requestJson(createPersonalApiKeyContract, {
        body: { name, access, scopes, expiresAt },
      })
    },
    onSettled: (_data, _error, variables) => {
      if (variables.keyType === 'personal') {
        void queryClient.invalidateQueries({ queryKey: apiKeysKeys.personal() })
        void queryClient.invalidateQueries({ queryKey: permissionGroupKeys.userConfigs() })
        return queryClient.invalidateQueries({ queryKey: apiKeysKeys.combineds() })
      }
      void queryClient.invalidateQueries({ queryKey: apiKeysKeys.workspace(variables.workspaceId) })
      return queryClient.invalidateQueries({
        queryKey: apiKeysKeys.combined(variables.workspaceId),
      })
    },
  })
}

/**
 * Delete API key mutation params
 */
type DeleteApiKeyParams = {
  workspaceId: string
  keyId: string
  keyType: 'personal' | 'workspace'
}

/**
 * Hook to delete an API key
 */
export function useDeleteApiKey() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ workspaceId, keyId, keyType }: DeleteApiKeyParams) => {
      if (keyType === 'workspace') {
        return requestJson(deleteWorkspaceApiKeyContract, {
          params: { id: workspaceId, keyId },
        })
      }

      return requestJson(deletePersonalApiKeyContract, { params: { id: keyId } })
    },
    onSettled: (_data, _error, variables) => {
      if (variables.keyType === 'personal') {
        void queryClient.invalidateQueries({ queryKey: apiKeysKeys.personal() })
        void queryClient.invalidateQueries({ queryKey: permissionGroupKeys.userConfigs() })
        return queryClient.invalidateQueries({ queryKey: apiKeysKeys.combineds() })
      }
      void queryClient.invalidateQueries({ queryKey: apiKeysKeys.workspace(variables.workspaceId) })
      return queryClient.invalidateQueries({
        queryKey: apiKeysKeys.combined(variables.workspaceId),
      })
    },
  })
}
