import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import type { ContractJsonResponse } from '@/lib/api/contracts'
import {
  listSearchHistoryContract,
  recordSearchHistoryContract,
  removeSearchHistorySourcesContract,
  type ViewedSearchSource,
} from '@/lib/api/contracts/knowledge/search-history'
import {
  SEARCH_HISTORY_STALE_TIME,
  searchHistoryKeys,
} from '@/hooks/queries/utils/search-history-keys'

export function useSearchHistory(organizationId: string | undefined, userId: string | undefined) {
  return useQuery({
    queryKey: searchHistoryKeys.list(organizationId, userId),
    queryFn: ({ signal }) =>
      requestJson(listSearchHistoryContract, { params: { id: organizationId ?? '' }, signal }),
    enabled: Boolean(organizationId && userId),
    staleTime: SEARCH_HISTORY_STALE_TIME,
  })
}

type SearchHistory = ContractJsonResponse<typeof listSearchHistoryContract>

/** Takes sources off Recents at once and puts them back if the server refuses. */
export function useRemoveSearchHistorySources(
  organizationId: string | undefined,
  userId: string | undefined
) {
  const queryClient = useQueryClient()
  const queryKey = searchHistoryKeys.list(organizationId, userId)
  return useMutation({
    mutationFn: (urls: readonly string[]) => {
      if (!organizationId) throw new Error('Search history needs an organization')
      return requestJson(removeSearchHistorySourcesContract, {
        params: { id: organizationId },
        body: { urls: [...urls] },
      })
    },
    onMutate: async (urls) => {
      await queryClient.cancelQueries({ queryKey })
      const previous = queryClient.getQueryData<SearchHistory>(queryKey)
      if (previous)
        queryClient.setQueryData<SearchHistory>(queryKey, {
          ...previous,
          sources: previous.sources.filter((source) => !urls.includes(source.url)),
        })
      return { previous }
    },
    onError: (_error, _urls, context) => {
      if (context?.previous) queryClient.setQueryData(queryKey, context.previous)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  })
}

export function useRecordSearchHistory(organizationId: string, userId: string | undefined) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (source: ViewedSearchSource) =>
      requestJson(recordSearchHistoryContract, {
        params: { id: organizationId },
        body: { kind: 'source', source },
        // Opening a document can replace the page, as on the Chrome new tab.
        keepalive: true,
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: searchHistoryKeys.list(organizationId, userId) }),
  })
}
