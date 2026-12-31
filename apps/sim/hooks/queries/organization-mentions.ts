import { useQuery } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  ORGANIZATION_MENTION_QUERY_MAX_LENGTH,
  type OrganizationMentionSearch,
  searchOrganizationMentionsContract,
} from '@/lib/api/contracts/organization-mentions'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

const ORGANIZATION_MENTIONS_STALE_TIME = 30 * 1000

const organizationMentionKeys = {
  all: ['organization-mentions'] as const,
  organizations: () => [...organizationMentionKeys.all, 'organization'] as const,
  organization: (organizationId: string) =>
    [...organizationMentionKeys.organizations(), organizationId] as const,
  search: (organizationId: string, query: string) =>
    [...organizationMentionKeys.organization(organizationId), query] as const,
}

async function fetchOrganizationMentions(
  organizationId: string,
  query: string,
  signal?: AbortSignal
): Promise<OrganizationMentionSearch> {
  return requestJson(searchOrganizationMentionsContract, {
    params: { id: organizationId },
    query: { q: query },
    signal,
  })
}

export interface OrganizationMentions {
  data: OrganizationMentionSearch | undefined
  /** The query `data` answers, once it is that query's own result rather than the last one's. */
  matchedQuery: string | undefined
  /** A result for what is typed has not arrived: the search is settling or in flight. */
  isPending: boolean
}

/**
 * What the caller can attach across the organization's workspaces, for `query` as typed: one
 * request once the typing settles, whatever the number of workspaces. The last search's matches
 * stay while the next one lands.
 */
export function useOrganizationMentions(
  organizationId: string,
  query: string,
  { enabled }: { enabled: boolean }
): OrganizationMentions {
  const active = enabled && Boolean(organizationId)
  const typed = query.trim().slice(0, ORGANIZATION_MENTION_QUERY_MAX_LENGTH)
  const settled = useSearchFilterValue(query, SEARCH_DEBOUNCE_MS)
    .trim()
    .slice(0, ORGANIZATION_MENTION_QUERY_MAX_LENGTH)
  const result = useQuery({
    queryKey: organizationMentionKeys.search(organizationId, settled),
    queryFn: ({ signal }) => fetchOrganizationMentions(organizationId, settled, signal),
    // A search that has not settled yet still reads as empty; that is not a request for everything.
    enabled: active && (settled !== '' || typed === ''),
    staleTime: ORGANIZATION_MENTIONS_STALE_TIME,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === organizationId ? previous : undefined,
  })
  return {
    data: result.data,
    matchedQuery: result.data && !result.isPlaceholderData ? settled : undefined,
    isPending: active && (typed !== settled || result.isFetching),
  }
}
