import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import type { ContractBodyInput } from '@/lib/api/contracts'
import {
  createOrganizationApiKeyContract,
  deleteOrganizationApiKeyContract,
  listOrganizationApiKeysContract,
} from '@/lib/api/contracts'

const organizationApiKeyKeys = {
  all: ['organization-api-keys'] as const,
  lists: () => [...organizationApiKeyKeys.all, 'list'] as const,
  list: (organizationId: string) => [...organizationApiKeyKeys.lists(), organizationId] as const,
}

const ORGANIZATION_API_KEY_LIST_STALE_TIME = 60 * 1000

function organizationApiKeysQueryOptions(organizationId: string) {
  return queryOptions({
    queryKey: organizationApiKeyKeys.list(organizationId),
    queryFn: async ({ signal }) =>
      (
        await requestJson(listOrganizationApiKeysContract, {
          params: { id: organizationId },
          signal,
        })
      ).keys,
    staleTime: ORGANIZATION_API_KEY_LIST_STALE_TIME,
  })
}

export function useOrganizationApiKeys(organizationId: string) {
  return useQuery(organizationApiKeysQueryOptions(organizationId))
}

type CreateOrganizationApiKeyInput = ContractBodyInput<typeof createOrganizationApiKeyContract> & {
  organizationId: string
}

export function useCreateOrganizationApiKey() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ organizationId, ...body }: CreateOrganizationApiKeyInput) =>
      (
        await requestJson(createOrganizationApiKeyContract, {
          params: { id: organizationId },
          body,
        })
      ).key,
    onSuccess: (_data, { organizationId }) =>
      queryClient.invalidateQueries({ queryKey: organizationApiKeyKeys.list(organizationId) }),
  })
}

export function useDeleteOrganizationApiKey() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ organizationId, keyId }: { organizationId: string; keyId: string }) =>
      requestJson(deleteOrganizationApiKeyContract, { params: { id: organizationId, keyId } }),
    onSettled: (_data, _error, { organizationId }) =>
      queryClient.invalidateQueries({ queryKey: organizationApiKeyKeys.list(organizationId) }),
  })
}
