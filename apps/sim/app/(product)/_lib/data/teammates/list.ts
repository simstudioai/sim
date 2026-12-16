'use client'

import { useMemo } from 'react'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { useWorkspaceTeammates } from '@/hooks/queries/workspace'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'
import { useSettingsSearch } from '@/hooks/use-settings-search'

/**
 * The Teammates tab's list, driven by its `?search=`: members and pending invitations a page at a
 * time, searched on the server once the term settles, with the next page asked for as the table
 * scrolls toward its end.
 */
export function useTeammateList(workspaceId: string) {
  const [search, setSearch] = useSettingsSearch()
  const term = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const list = useWorkspaceTeammates(workspaceId, term)
  const teammates = useMemo(
    () => list.data?.pages.flatMap((page) => page.teammates) ?? [],
    [list.data]
  )
  // Placeholder rows belong to the previous search, and asking for a page cancels a running refetch.
  const hasMore = list.hasNextPage && !list.isPlaceholderData && !list.isFetching
  const { isFetchingNextPage, isFetchNextPageError, fetchNextPage } = list
  const loadMore = useMemo(
    () => ({
      hasMore,
      loading: isFetchingNextPage,
      error: isFetchNextPageError ? 'Couldn’t load more teammates' : undefined,
      onLoadMore: () => void fetchNextPage(),
    }),
    [hasMore, isFetchingNextPage, isFetchNextPageError, fetchNextPage]
  )
  return {
    /** A failed refresh keeps its rows; only a list that never loaded reports a failure. */
    status: list.isLoadingError
      ? ('error' as const)
      : list.data
        ? ('success' as const)
        : ('pending' as const),
    retrying: list.isFetching,
    retry: () => void list.refetch(),
    teammates,
    term,
    search,
    setSearch,
    loadMore,
  }
}
