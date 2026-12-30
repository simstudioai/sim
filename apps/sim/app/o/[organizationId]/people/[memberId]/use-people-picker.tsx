import { useState } from 'react'
import { Avatar } from '@sim/emcn'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { PEOPLE_SEARCH_MAX_LENGTH } from '@/lib/people/validation'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { usePeople } from '@/hooks/queries/people'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

/** Paginated search over the organization's members, for choosing a person's manager. */
export function usePeoplePicker(organizationId: string, excludeMemberId: string) {
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState(false)
  const term = useSearchFilterValue(search.trim(), SEARCH_DEBOUNCE_MS)
  const query = usePeople(organizationId, term, { scope: 'members', enabled: open })
  const waiting = search.trim() !== term || query.isPlaceholderData
  const people =
    waiting || query.isRefetchError
      ? []
      : (query.data?.pages ?? []).flatMap((page) =>
          page.people.filter((person) => person.memberId !== excludeMemberId)
        )
  return {
    people,
    pickerProps: {
      searchable: true,
      searchMaxLength: PEOPLE_SEARCH_MAX_LENGTH,
      searchMode: 'server' as const,
      onSearchChange: setSearch,
      onOpenChange: setOpen,
      options: people.map((person) => ({
        value: person.memberId,
        label: [person.name, person.title, person.email].filter(Boolean).join(' · '),
        iconElement: <Avatar size='xs' name={person.name} src={person.image} aria-hidden />,
      })),
      hasMore: query.hasNextPage && !waiting,
      onLoadMore: () => void query.fetchNextPage(),
      isLoading: waiting || (query.isFetching && !query.isFetchingNextPage),
      isLoadingMore: query.isFetchingNextPage,
      error: query.error
        ? getUserFacingErrorMessage(query.error, "Couldn't load people")
        : undefined,
      // A failed next page keeps the combobox's own Load more retry.
      onRetry: query.isFetchNextPageError ? undefined : () => void query.refetch(),
    },
  }
}
