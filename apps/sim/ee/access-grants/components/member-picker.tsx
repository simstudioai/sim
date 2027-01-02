'use client'

import { useState } from 'react'
import { ChipCombobox, type ComboboxOption } from '@sim/emcn'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { useOrganizationRoster } from '@/hooks/queries/organization'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

interface MemberPickerProps {
  organizationId: string
  /** The chosen member, labelled by name or email. */
  selected: { userId: string; label: string } | null
  onChange: (userId: string) => void
}

/** Picks one organization member, searched on the server a page at a time. */
export function MemberPicker({ organizationId, selected, onChange }: MemberPickerProps) {
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState(false)
  const typed = search.trim()
  const term = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const roster = useOrganizationRoster(organizationId, term, { enabled: open })
  const waiting = typed !== term || roster.isPlaceholderData
  const members = waiting
    ? []
    : (roster.data?.members ?? []).filter((member) => member.role !== 'external')
  const options: ComboboxOption[] = [
    ...(selected && !members.some((member) => member.userId === selected.userId)
      ? [{ value: selected.userId, label: selected.label, hidden: typed !== '' }]
      : []),
    ...members.map((member) => ({ value: member.userId, label: member.name || member.email })),
  ]

  return (
    <ChipCombobox
      aria-label='Member'
      options={options}
      value={selected?.userId ?? ''}
      onChange={onChange}
      placeholder='Select member'
      searchable
      searchMode='server'
      onSearchChange={setSearch}
      onOpenChange={setOpen}
      searchPlaceholder='Search members…'
      isLoading={waiting || roster.isPending}
      hasMore={!waiting && roster.hasNextPage}
      isLoadingMore={roster.isFetchingNextPage}
      onLoadMore={() => void roster.fetchNextPage()}
      error={
        roster.error ? getUserFacingErrorMessage(roster.error, "Couldn't load members") : undefined
      }
      emptyMessage={term ? 'No matching members' : 'No members yet'}
      align='start'
      dropdownWidth={256}
      className='w-auto max-w-64'
    />
  )
}
