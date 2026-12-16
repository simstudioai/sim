'use client'

import { useState } from 'react'
import { Checkbox, Chip, ChipInput, cn, OverflowText } from '@sim/emcn'
import { Search } from '@sim/emcn/icons'
import { formatDay } from '@/lib/core/utils/date-display'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  describeProgress,
  type ImportedSection,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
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
  isReadOnly: boolean
  onTick: (id: string, selected: boolean) => void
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
  isReadOnly,
  onTick,
}: SectionItemsProps) {
  const [search, setSearch] = useState('')
  const [shown, setShown] = useState(FIRST_SHOWN)
  const query = useDebounce(search, SEARCH_DEBOUNCE_MS).trim()
  const list = useGleanImportItems(organizationId, { section, search: query || undefined, asOf })
  const items = list.data?.pages.flatMap((page) => page.items) ?? []
  const hasMore = items.length > shown || list.hasNextPage
  const remaining = found - Math.min(shown, items.length)

  const showMore = () => {
    const next = shown + SHOWN_MORE
    setShown(next)
    if (items.length < next && list.hasNextPage) void list.fetchNextPage()
  }

  return (
    <div className='flex flex-col gap-2 border-[var(--border)] border-t bg-[var(--surface-2)] px-3 py-3 sm:pl-[38px]'>
      {found > FIRST_SHOWN && (
        <ChipInput
          icon={Search}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value)
            setShown(FIRST_SHOWN)
          }}
          placeholder='Search by title'
          aria-label={`Search ${label}`}
        />
      )}
      {list.isPending ? (
        <SettingsEmptyState variant='inline'>Loading</SettingsEmptyState>
      ) : list.isError && items.length === 0 ? (
        <SettingsQueryErrorState
          variant='inline'
          error={list.error}
          fallback="Couldn't load these items"
          isRetrying={list.isFetching}
          onRetry={() => void list.refetch()}
        />
      ) : items.length === 0 ? (
        <SettingsEmptyState variant='inline'>No titles match.</SettingsEmptyState>
      ) : (
        <ul className={cn('flex flex-col', list.isPlaceholderData && 'opacity-60')}>
          {items.slice(0, shown).map((item) => {
            const date = item.gleanUpdatedAt ?? item.gleanCreatedAt
            return (
              <li key={item.id}>
                <label
                  htmlFor={item.id}
                  className='flex min-h-8 cursor-pointer items-center gap-2.5 py-1 text-sm'
                >
                  <Checkbox
                    id={item.id}
                    size='sm'
                    checked={item.selected}
                    disabled={isReadOnly}
                    onCheckedChange={(checked) => onTick(item.id, checked === true)}
                  />
                  <OverflowText
                    label={item.title || 'Untitled'}
                    className={cn(
                      'flex-1',
                      item.selected ? 'text-[var(--text-body)]' : 'text-[var(--text-muted)]'
                    )}
                  />
                  {item.previewNotes[0] && (
                    <OverflowText
                      label={item.previewNotes[0]}
                      className='max-w-[180px] text-[var(--text-muted)] text-caption max-sm:hidden'
                    />
                  )}
                  {hasImported && (
                    <span className='w-[76px] shrink-0 text-right text-[var(--text-muted)] text-caption'>
                      {describeProgress(item)}
                    </span>
                  )}
                  {date && (
                    <span className='w-[84px] shrink-0 text-right text-[var(--text-muted)] text-caption'>
                      {formatDay(date)}
                    </span>
                  )}
                </label>
              </li>
            )
          })}
        </ul>
      )}
      {list.isError && items.length > 0 && (
        <SettingsQueryErrorState
          variant='inline'
          error={list.error}
          fallback={
            list.isFetchNextPageError ? "Couldn't load more items" : "Couldn't refresh these items"
          }
          isRetrying={list.isFetching}
          onRetry={() => void (list.isFetchNextPageError ? list.fetchNextPage() : list.refetch())}
        />
      )}
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <p className='order-last text-[var(--text-muted)] text-caption'>
          {newComeOver ? 'New ones come over too.' : 'Only the ones you tick come over.'}{' '}
          {hasImported
            ? 'Unticking stops updates from Glean. A copy already in Sim stays.'
            : newComeOver && 'Unticked ones stay out.'}
        </p>
        {hasMore && (
          <Chip onClick={showMore} disabled={list.isFetchingNextPage}>
            {list.isFetchingNextPage
              ? 'Loading'
              : query
                ? 'Show more'
                : `Show ${Math.min(remaining, SHOWN_MORE).toLocaleString()} more`}
          </Chip>
        )}
      </div>
    </div>
  )
}
