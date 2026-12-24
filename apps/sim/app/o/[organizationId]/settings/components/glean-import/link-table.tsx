'use client'

import { type ReactNode, useState } from 'react'
import { ActivityRow, CheckboxRow, OverflowText, SearchField } from '@sim/emcn'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'

/** A company can have thousands, and a window that draws them all is slow to type in. */
const SHOWN_AT_ONCE = 200

interface LinkRow {
  id: string
  name: string
  url: string | null
  /** What else is said of it, under where it leads. */
  note: string | null
  /** Whose it is or will be, to search by. */
  ownerName: string
  end: ReactNode
  /** Null for a link that cannot be added now, which has no box: an empty one would be a choice. */
  isTicked: boolean | null
}

interface LinkTableProps {
  rows: LinkRow[]
  /** Without it the links are only listed. */
  onTick?: (ids: string[], ticked: boolean) => void
  /** What each row's right side says, named on the line that ticks them all. */
  endLabel?: string
  /** The ticks have been sent, so changing one would change nothing. */
  isReadOnly?: boolean
}

/** Where a link leads and what else is said of it, under its name. */
function LinkDetail({ url, note }: Pick<LinkRow, 'url' | 'note'>) {
  return (
    <span className='flex min-w-0 flex-col'>
      {url && <OverflowText label={url.replace(/^https?:\/\//, '')} />}
      {note && <span className='text-pretty'>{note}</span>}
    </span>
  )
}

/** Links to search and, where they can be, tick. What a search hides keeps its tick. */
export function LinkTable({ rows, onTick, endLabel, isReadOnly = false }: LinkTableProps) {
  const [search, setSearch] = useState('')
  const [shown, setShown] = useState(SHOWN_AT_ONCE)
  const query = search.trim().toLowerCase()
  const found = rows.filter(({ name, url, ownerName }) =>
    [name, url ?? '', ownerName].some((text) => text.toLowerCase().includes(query))
  )
  /** What the box at the top changes: every link, or while searching only those shown. */
  const tickable = found.filter(({ isTicked }) => isTicked !== null)
  const ticked = tickable.filter(({ isTicked }) => isTicked).length
  const isAll = tickable.length > 0 && ticked === tickable.length
  const count = tickable.length.toLocaleString()

  return (
    <>
      <SearchField
        value={search}
        onChange={(value) => {
          setSearch(value)
          setShown(SHOWN_AT_ONCE)
        }}
        placeholder='Search links…'
      />
      {onTick && tickable.length > 0 && (
        <CheckboxRow
          id='glean-links-all'
          size='sm'
          aria-label={query ? 'Add the links shown' : 'Add all links'}
          checked={isAll || (ticked > 0 && 'indeterminate')}
          disabled={isReadOnly}
          onCheckedChange={() =>
            onTick(
              tickable.map(({ id }) => id),
              !isAll
            )
          }
          trailing={
            endLabel && (
              <span className='shrink-0 text-caption text-[var(--text-muted)]'>{endLabel}</span>
            )
          }
        >
          <span className='flex-1 text-caption text-[var(--text-muted)]'>
            {query
              ? `Only the ${count} shown`
              : tickable.length === 1
                ? '1 link'
                : `All ${count} links`}
          </span>
        </CheckboxRow>
      )}
      <SettingsList empty='No matching links'>
        {found.slice(0, shown).map(({ id, name, url, note, end, isTicked }) =>
          onTick && isTicked !== null ? (
            <li key={id}>
              <CheckboxRow
                id={`glean-link-${id}`}
                size='sm'
                alignStart
                aria-label={`Add ${name}`}
                checked={isTicked}
                disabled={isReadOnly}
                onCheckedChange={(checked) => onTick([id], checked === true)}
                trailing={
                  <span className='max-w-45 shrink-0 self-start py-1.25 text-caption text-[var(--text-muted)]'>
                    {end}
                  </span>
                }
              >
                <span className='flex min-w-0 flex-1 flex-col'>
                  <OverflowText label={name} className='text-sm text-[var(--text-primary)]' />
                  <span className='text-caption text-[var(--text-muted)]'>
                    <LinkDetail url={url} note={note} />
                  </span>
                </span>
              </CheckboxRow>
            </li>
          ) : (
            <ActivityRow
              key={id}
              readOnly
              title={name}
              detail={url || note ? <LinkDetail url={url} note={note} /> : undefined}
              textMetadata={end}
            />
          )
        )}
      </SettingsList>
      <SettingsListPagination
        hasNextPage={found.length > shown}
        isFetchingNextPage={false}
        isFetchNextPageError={false}
        error={null}
        fetchNextPage={async () => setShown(shown + SHOWN_AT_ONCE)}
        fallback="Couldn't show more links"
      />
    </>
  )
}
