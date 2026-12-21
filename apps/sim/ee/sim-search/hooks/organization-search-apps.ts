import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  listOrganizationSearchAppsContract,
  revokeOrganizationSearchAppContract,
} from '@/lib/api/contracts/organization-search-apps'
import { oauthProviderKeys } from '@/hooks/queries/oauth-provider'

const ORGANIZATION_SEARCH_APPS_STALE_TIME = 30_000

const organizationSearchAppKeys = {
  all: ['organization-search-apps'] as const,
  lists: () => [...organizationSearchAppKeys.all, 'list'] as const,
  list: (organizationId: string) => [...organizationSearchAppKeys.lists(), organizationId] as const,
}

/** The OAuth apps members connected to Sim Search, for an organization admin. */
export function useOrganizationSearchApps(organizationId: string) {
  return useQuery({
    queryKey: organizationSearchAppKeys.list(organizationId),
    queryFn: ({ signal }) =>
      requestJson(listOrganizationSearchAppsContract, { params: { id: organizationId }, signal }),
    enabled: Boolean(organizationId),
    staleTime: ORGANIZATION_SEARCH_APPS_STALE_TIME,
  })
}

/** Signs every current member out of one app, every install of it, then reloads the list. */
export function useRevokeOrganizationSearchApp(organizationId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (key: string) =>
      requestJson(revokeOrganizationSearchAppContract, {
        params: { id: organizationId },
        body: { key },
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: organizationSearchAppKeys.list(organizationId) })
      queryClient.invalidateQueries({ queryKey: oauthProviderKeys.authorizedApps() })
    },
  })
}
