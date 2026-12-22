import type { PickerServerSearch } from '@sim/emcn/picker/search-popup'
import type { SelectorSearch } from '@/app/(product)/_lib/data/workflow-editor/selectors'

/** A provider-backed list's progress, as `useSelectorOptions` and `useFetchedOptions` report it. */
interface SelectorListState {
  isLoading: boolean
  isFetchingMore: boolean
  isLoadingAll: boolean
  hasMore: boolean
  truncated: boolean
  error: string | null
  loadMore: () => void
  loadAll: () => void
  refetch: () => void
}

/**
 * The picker search for a provider-backed list: the typed query (debounced before it reaches the
 * provider), paging as the list scrolls, every page when a search needs them, and the empty and
 * partial states the legacy list named.
 */
export function selectorPickerSearch(
  search: SelectorSearch,
  list: SelectorListState,
  hasOptions: boolean
): PickerServerSearch {
  const searching = search.query.trim().length > 0
  const searchAll = searching && list.hasMore
  return {
    query: search.query,
    onQueryChange: (query, { reason }) => {
      if (reason !== 'item-press') search.setQuery(query)
    },
    hasMore: list.hasMore && !searchAll,
    loading: list.isLoading || list.isFetchingMore || list.isLoadingAll,
    error: list.error ?? undefined,
    onLoadMore: list.loadMore,
    onRetry: list.refetch,
    emptyMessage:
      list.truncated && searching
        ? 'No matches in partial results'
        : list.hasMore && searching
          ? 'No matches in loaded options'
          : list.hasMore
            ? 'No options loaded'
            : searching
              ? 'No matching options'
              : 'No options available',
    command: searchAll
      ? {
          label: 'Search all options',
          icon: 'I089',
          disabled: list.isLoadingAll,
          onSelect: list.loadAll,
        }
      : undefined,
    note: !searchAll && list.truncated && hasOptions ? 'Showing partial results' : undefined,
  }
}
