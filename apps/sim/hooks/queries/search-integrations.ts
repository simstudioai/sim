import { useQuery } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import { listSearchIntegrationsContract } from '@/lib/api/contracts/knowledge/search-integrations'
import {
  SEARCH_INTEGRATIONS_STALE_TIME,
  searchIntegrationKeys,
} from '@/hooks/queries/utils/search-integration-keys'

/**
 * The organization's search integration policies. A plain read of a core contract, so free code
 * (Home, Connect) can show what is approved without loading the Enterprise search module.
 */
export function useSearchIntegrations(organizationId: string, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: searchIntegrationKeys.list(organizationId),
    queryFn: async ({ signal }) =>
      (await requestJson(listSearchIntegrationsContract, { query: { organizationId }, signal }))
        .data,
    staleTime: SEARCH_INTEGRATIONS_STALE_TIME,
    enabled: Boolean(organizationId) && (options?.enabled ?? true),
  })
}
