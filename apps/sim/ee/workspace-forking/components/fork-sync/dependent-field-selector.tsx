'use client'

import { useMemo, useState } from 'react'
import { ChipCombobox, type ComboboxOption } from '@sim/emcn'
import type { SelectorKey } from '@/lib/selectors/manifest'
import type { SelectorContext } from '@/lib/selectors/types'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { dependentFieldNoun } from '@/ee/workspace-forking/components/fork-sync/dependent-field-noun'
import { useSelectorOptionDetail, useSelectorOptions } from '@/hooks/queries/selectors'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

interface DependentFieldSelectorProps {
  selectorKey: SelectorKey
  /** Full selector context, including the newly-chosen parent value. */
  context: Record<string, string>
  /** Workspace whose parent resource the selector browses. */
  workspaceId: string
  /** False until the parent (credential/KB) target is chosen. */
  enabled: boolean
  value: string
  onChange: (value: string) => void
  title: string
  /** Sets `aria-required` on the picker, for a field the sync can't run without. */
  required?: boolean
}

/**
 * A controlled, standalone selector for the sync page's pre-sync reconfigure: fetches
 * options via the shared selector data layer (the same `useSelectorOptions` registry the
 * canvas selectors use) without the canvas store/blockId coupling. Mirrors
 * {@link ConnectorSelectorField}.
 */
export function DependentFieldSelector({
  selectorKey,
  context,
  workspaceId,
  enabled,
  value,
  onChange,
  title,
  required = false,
}: DependentFieldSelectorProps) {
  const selectorContext = useMemo<SelectorContext>(() => {
    const ctx: SelectorContext = {}
    Object.assign(ctx, context)
    return ctx
  }, [context])

  const [searchTerm, setSearchTerm] = useState('')
  const activeSearch = useSearchFilterValue(searchTerm.trim(), SEARCH_DEBOUNCE_MS)
  const surfaceId = `fork:${title}`

  const {
    data: options = [],
    isLoading,
    isFetchingMore,
    isLoadingAll,
    hasMore,
    truncated,
    loadMore,
    loadAll,
  } = useSelectorOptions(selectorKey, {
    context: selectorContext,
    scope: { kind: 'workspace', workspaceId },
    search: activeSearch,
    enabled,
    surfaceId,
  })
  const { data: selectedOption, isLoading: isLoadingSelectedOption } = useSelectorOptionDetail(
    selectorKey,
    {
      context: selectorContext,
      scope: { kind: 'workspace', workspaceId },
      detailId: value || undefined,
      enabled: enabled && Boolean(value),
      surfaceId,
    }
  )

  const comboboxOptions = useMemo<ComboboxOption[]>(() => {
    const mapped = options.map((option) => ({ label: option.label, value: option.id }))
    if (!selectedOption || mapped.some((option) => option.value === selectedOption.id)) {
      return mapped
    }
    return [{ label: selectedOption.label, value: selectedOption.id }, ...mapped]
  }, [options, selectedOption])

  const noun = dependentFieldNoun(title)

  return (
    <ChipCombobox
      aria-required={required || undefined}
      className='w-full'
      options={comboboxOptions}
      value={value || undefined}
      onChange={(next) => onChange(next)}
      searchable
      onSearchChange={setSearchTerm}
      searchPlaceholder={`Search ${noun}…`}
      placeholder={`Select ${noun}`}
      disabled={!enabled}
      isLoading={enabled && (isLoading || isLoadingSelectedOption)}
      hasMore={hasMore}
      isLoadingMore={isFetchingMore}
      isLoadingAll={isLoadingAll}
      truncated={truncated}
      onLoadMore={loadMore}
      onLoadAll={loadAll}
      emptyMessage={`No matching ${noun}`}
    />
  )
}
