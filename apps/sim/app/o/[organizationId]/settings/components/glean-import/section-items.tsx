'use client'

import { useState } from 'react'
import { CheckboxRow, cn, EmptyLine, OverflowText, SearchField } from '@sim/emcn'
import { formatDay } from '@sim/utils/formatting'
import type { GleanImportItem } from '@/lib/api/contracts/glean-import'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  describeProgress,
  type ImportedSection,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { LoadFailed } from '@/app/o/[organizationId]/settings/components/glean-import/notice'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { useGleanImportItems } from '@/hooks/queries/glean-import'
import { useDebounce } from '@/hooks/use-debounce'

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
  const query = useDebounce(search, SEARCH_DEBOUNCE_MS).trim()
  const list = useGleanImportItems(organizationId, { section, search: query || undefined, asOf })
  const items = list.data?.pages.flatMap((page) => page.items) ?? []
  const hasMore = items.length > shown || list.hasNextPage

  /** Reveals loaded items first and reads the next page only when they run out; a failed page is read again. */
  const showMore = async () => {
    if (list.isFetchNextPageError) return list.fetchNextPage()
    const next = shown + SHOWN_MORE
    setShown(next)
    if (items.length < next && list.hasNextPage) await list.fetchNextPage()
  }

  return (
    <div className='flex flex-col gap-2 pt-3 sm:pl-6'>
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
        <LoadFailed
          message="Couldn't load these items"
          isRetrying={list.isFetching}
          onRetry={() => void list.refetch()}
        />
      ) : items.length === 0 ? (
        <EmptyLine>No matching items</EmptyLine>
      ) : (
        <ul className={cn('flex flex-col', list.isPlaceholderData && 'opacity-60')}>
          {items.slice(0, shown).map((item) => {
            const date = item.sourceUpdatedAt ?? item.sourceCreatedAt
            return (
              <li key={item.id}>
                <CheckboxRow
                  id={item.id}
                  size='sm'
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
        <LoadFailed
          message="Couldn't refresh these items"
          isRetrying={list.isFetching}
          onRetry={() => void list.refetch()}
        />
      )}
      {items.length > 0 && (
        <SettingsListPagination
          hasNextPage={hasMore}
          isFetchingNextPage={list.isFetchingNextPage}
          isFetchNextPageError={list.isFetchNextPageError}
          error={list.error}
          fetchNextPage={showMore}
          fallback="Couldn't load more items"
        />
      )}
      <p className='text-caption text-[var(--text-muted)]'>
        {newComeOver ? 'New items come over too.' : 'Only the items you select come over.'}{' '}
        {hasImported
          ? 'Deselecting stops updates from Glean. A copy already in Sim stays.'
          : newComeOver && items.some((item) => !item.selected) && 'Items you deselect stay out.'}
      </p>
    </div>
  )
}
