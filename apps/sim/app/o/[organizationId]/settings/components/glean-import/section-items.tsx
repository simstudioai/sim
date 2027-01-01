'use client'

import { useState } from 'react'
import { CheckboxRow, Chip, cn, EmptyLine, OverflowText, SearchField } from '@sim/emcn'
import { formatCount, formatDay } from '@sim/utils/formatting'
import { QueryLoadError, ResourceLoadError } from '@/components/resource-states'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type { GleanImportItem } from '@/lib/api/contracts/glean-import'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  describeProgress,
  type ImportedSection,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { useGleanImportItems } from '@/hooks/queries/glean-import'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

const FIRST_SHOWN = 8
const SHOWN_MORE = 50

interface SectionItemsProps {
  organizationId: string
  section: ImportedSection
  label: string
  asOf: string
  found: number
  /** Whether items that appear in Glean later come over by themselves. */
  newComeOver: boolean
  /** Says what became of each item, for someone who has imported before. */
  hasImported: boolean
  onTick: (item: GleanImportItem, selected: boolean) => void
}

/** One type's items, to tick one by one. */
export function SectionItems({
  organizationId,
  section,
  label,
  asOf,
  found,
  newComeOver,
  hasImported,
  onTick,
}: SectionItemsProps) {
  const [search, setSearch] = useState('')
  const [shown, setShown] = useState(FIRST_SHOWN)
  const query = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const list = useGleanImportItems(organizationId, { section, search: query || undefined, asOf })
  const items = list.data?.pages.flatMap((page) => page.items) ?? []
  const hasMore = items.length > shown || list.hasNextPage
  // Not above zero once a run has listed more than when the count was read.
  const remaining = found - Math.min(shown, items.length)

  /** Reveals loaded items first and reads the next page only when they run out. */
  const showMore = () => {
    const next = shown + SHOWN_MORE
    setShown(next)
    if (items.length < next && list.hasNextPage) void list.fetchNextPage()
  }

  return (
    <div className='flex flex-col gap-2 px-2 pt-3 sm:pl-6'>
      {found > FIRST_SHOWN && (
        <SearchField
          value={search}
          onChange={(value) => {
            setSearch(value)
            setShown(FIRST_SHOWN)
          }}
          placeholder='Search items…'
          aria-label={`Search ${label}`}
        />
      )}
      {list.isPending ? null : list.isError && items.length === 0 ? (
        <QueryLoadError query={list} fallback="Couldn't load these items" />
      ) : items.length === 0 ? (
        <EmptyLine>No matching items</EmptyLine>
      ) : (
        <ul
          className={cn('flex flex-col transition-opacity', list.isPlaceholderData && 'opacity-50')}
        >
          {items.slice(0, shown).map((item) => {
            const date = item.sourceUpdatedAt ?? item.sourceCreatedAt
            return (
              <li key={item.id}>
                <CheckboxRow
                  id={item.id}
                  size='sm'
                  bleed
                  checked={item.selected}
                  onCheckedChange={(checked) => onTick(item, checked === true)}
                >
                  <OverflowText
                    label={item.title || 'Untitled'}
                    className={cn(
                      'flex-1 text-sm',
                      item.selected ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                    )}
                  />
                  {item.previewNotes[0] && (
                    <OverflowText
                      label={item.previewNotes[0]}
                      className='max-w-45 text-caption text-[var(--text-muted)] max-sm:hidden'
                    />
                  )}
                  {hasImported && (
                    <span className='w-19 shrink-0 text-right text-caption text-[var(--text-muted)]'>
                      {describeProgress(item)}
                    </span>
                  )}
                  {date && (
                    <span className='w-21 shrink-0 text-right text-caption text-[var(--text-muted)] max-sm:hidden'>
                      {formatDay(date)}
                    </span>
                  )}
                </CheckboxRow>
              </li>
            )
          })}
        </ul>
      )}
      {list.isError && !list.isFetchNextPageError && items.length > 0 && (
        <QueryLoadError query={list} fallback="Couldn't refresh these items" />
      )}
      {list.isFetchNextPageError ? (
        <ResourceLoadError
          message={getUserFacingErrorMessage(list.error, "Couldn't load more items")}
          isRetrying={list.isFetchingNextPage}
          onRetry={() => void list.fetchNextPage()}
          inline
        />
      ) : (
        items.length > 0 &&
        hasMore && (
          <Chip
            edge='start'
            className='self-start'
            aria-busy={list.isFetchingNextPage}
            onClick={list.isFetchingNextPage ? undefined : showMore}
          >
            {list.isFetchingNextPage
              ? 'Loading more'
              : query || remaining <= 0
                ? 'Show more'
                : `Show ${formatCount(Math.min(remaining, SHOWN_MORE))} more`}
          </Chip>
        )
      )}
      <p className='text-caption text-[var(--text-muted)]'>
        {[
          newComeOver ? 'New items are imported too' : 'Only selected items are imported',
          hasImported
            ? 'Deselecting stops updates from Glean. Copies already in Sim are kept'
            : newComeOver &&
              items.some((item) => !item.selected) &&
              "Deselected items aren't imported",
        ]
          .filter(Boolean)
          .join('. ')}
      </p>
    </div>
  )
}
