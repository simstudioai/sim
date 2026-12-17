'use client'

import { type ReactNode, useState } from 'react'
import {
  Checkbox,
  Chip,
  ChipInput,
  cn,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeClass,
  useScrollEdges,
} from '@sim/emcn'
import { Search } from '@sim/emcn/icons'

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
  endLabel: string
  /** Without it the links are only listed. */
  onTick?: (ids: string[], ticked: boolean) => void
  /** The ticks have been sent, so changing one would change nothing. */
  isReadOnly?: boolean
}

/** Links to search and, where they can be, tick. What a search hides keeps its tick. */
export function LinkTable({ rows, endLabel, onTick, isReadOnly = false }: LinkTableProps) {
  const [search, setSearch] = useState('')
  const [shown, setShown] = useState(SHOWN_AT_ONCE)
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null)
  const { bottom } = useScrollEdges(scrollElement)
  const query = search.trim().toLowerCase()
  const found = rows.filter(({ name, url, ownerName }) =>
    [name, url ?? '', ownerName].some((text) => text.toLowerCase().includes(query))
  )
  /** What the box at the top changes: every link, or while searching only those shown. */
  const tickable = found.filter(({ isTicked }) => isTicked !== null)
  const ticked = tickable.filter(({ isTicked }) => isTicked).length
  const isAll = tickable.length > 0 && ticked === tickable.length
  const count = tickable.length.toLocaleString()
  const heading =
    !onTick || tickable.length === 0
      ? 'Link'
      : query
        ? `Only the ${count} shown`
        : tickable.length === 1
          ? '1 link'
          : `All ${count} links`

  return (
    <>
      <ChipInput
        icon={Search}
        value={search}
        onChange={(event) => {
          setSearch(event.target.value)
          setShown(SHOWN_AT_ONCE)
        }}
        placeholder='Search by name, destination or owner'
        aria-label='Search links'
      />
      <div className='overflow-hidden rounded-lg border border-[var(--border)]'>
        {/* The heading stays at the top, and rows pass under it, so only the bottom fades. */}
        <div
          ref={setScrollElement}
          {...scrollFadeAttributes({ top: false, bottom })}
          className={cn('h-[320px] overflow-y-auto', scrollFadeClass)}
        >
          <table className='w-full table-fixed text-sm'>
            <thead>
              <tr className='sticky top-0 z-[1] bg-[var(--surface-2)] text-left text-[var(--text-muted)] text-caption after:absolute after:inset-x-0 after:bottom-0 after:border-[var(--border)] after:border-b'>
                <th scope='col' className='px-3 py-2 font-normal'>
                  <span className='flex items-center gap-2.5'>
                    {onTick && (
                      <Checkbox
                        size='sm'
                        aria-label={query ? 'Add the links shown' : 'Add all links'}
                        checked={isAll || (ticked > 0 && 'indeterminate')}
                        disabled={isReadOnly || tickable.length === 0}
                        onCheckedChange={() =>
                          onTick(
                            tickable.map(({ id }) => id),
                            !isAll
                          )
                        }
                      />
                    )}
                    {heading}
                  </span>
                </th>
                <th scope='col' className='w-[112px] px-3 py-2 font-normal sm:w-[150px]'>
                  {endLabel}
                </th>
              </tr>
            </thead>
            <tbody>
              {found.length === 0 && (
                <tr>
                  <td colSpan={2} className='px-3 py-6 text-center text-[var(--text-muted)]'>
                    No links match.
                  </td>
                </tr>
              )}
              {found.slice(0, shown).map(({ id, name, url, note, end, isTicked }) => (
                <tr key={id} className='border-[var(--border)] border-b last:border-b-0'>
                  <td className='px-3 py-2'>
                    <span className='flex items-start gap-2.5'>
                      {onTick && (
                        <Checkbox
                          size='sm'
                          className={cn('mt-[3px]', isTicked === null && 'invisible')}
                          aria-label={`Add ${name}`}
                          checked={isTicked === true}
                          disabled={isReadOnly || isTicked === null}
                          onCheckedChange={(checked) => onTick([id], checked === true)}
                        />
                      )}
                      <span className='flex min-w-0 flex-1 flex-col'>
                        <OverflowText label={name} className='text-[var(--text-body)]' />
                        {url && (
                          <OverflowText
                            label={url.replace(/^https?:\/\//, '')}
                            className='text-[var(--text-muted)] text-caption'
                          />
                        )}
                        {note && (
                          <span className='text-pretty text-[var(--text-muted)] text-caption'>
                            {note}
                          </span>
                        )}
                      </span>
                    </span>
                  </td>
                  <td className='px-3 py-2 align-top text-[var(--text-body)]'>{end}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {found.length > shown && (
            <div className='flex justify-center py-2'>
              <Chip onClick={() => setShown(shown + SHOWN_AT_ONCE)}>
                Show {Math.min(SHOWN_AT_ONCE, found.length - shown).toLocaleString()} more
              </Chip>
            </div>
          )}
        </div>
      </div>
    </>
  )
}
