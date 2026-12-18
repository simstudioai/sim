'use client'

import { useRef } from 'react'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { PageColumn } from '@sim/emcn-platform/page-column'
import { DirectoryHeading } from '@/app/(product)/_components/resource-directory/resource-directory'
import { usePeopleWeb } from '@/app/(product)/_lib/data/people'
import styles from '@/app/(product)/o/[organizationId]/people/_components/people-page/people-page.module.css'
import {
  PeopleWeb,
  type PeopleWebHandle,
} from '@/app/(product)/o/[organizationId]/people/_components/people-web/people-web'
import { PersonCard } from '@/app/(product)/o/[organizationId]/people/_components/person-card/person-card'

interface PeoplePageProps {
  organizationId: string
}

/**
 * People: the whole organization as one top-down chart, opening on the viewer as if they had picked
 * themself: their reporting line traced, their details in a card at the chart's end, and the chart
 * at a legible zoom with them clear of the card. Someone with no place in the chart opens on its
 * top levels with no card. Picking someone, by a click or Enter on a search, does the same for
 * them; closing the card picks no one. Search lights everyone who matches and flies to the best
 * match.
 */
export function PeoplePage({ organizationId }: PeoplePageProps) {
  const web = usePeopleWeb(organizationId)
  const view = useRef<PeopleWebHandle>(null)
  const cover = useRef<HTMLElement>(null)
  const { people, tree, matches, search, card } = web
  const picked = people?.[web.focusIndex]
  const searching = Boolean(search.query.trim())

  function pick(index: number) {
    const person = people?.[index]
    if (!person) return
    if (index === web.focusIndex) {
      search.onQueryChange('')
      view.current?.show(index)
    } else web.pick(person.memberId)
  }

  return (
    <main className={styles.page}>
      <PageColumn>
        <div className={styles.frame}>
          <DirectoryHeading title='People' />
          <ControlBar
            search={
              <form
                role='search'
                onSubmit={(event) => {
                  event.preventDefault()
                  if (matches[0] !== undefined) pick(matches[0])
                }}
              >
                <SearchField
                  variant='quiet'
                  label='Search people'
                  placeholder='Search people…'
                  value={search.query}
                  onValueChange={search.onQueryChange}
                />
              </form>
            }
          >
            {searching && people && (
              <span className={styles.count} data-type='T043' role='status'>
                {matches.length
                  ? `${matches.length.toLocaleString()} ${matches.length === 1 ? 'person' : 'people'}`
                  : 'No matching people'}
              </span>
            )}
          </ControlBar>
        </div>
      </PageColumn>
      {web.error && !tree && (
        <FailureNotice message='People could not be loaded.' onRetry={web.retry} />
      )}
      {people && tree && (
        <div className={styles.stage}>
          <PeopleWeb
            ref={view}
            people={people}
            tree={tree}
            focusIndex={web.focusIndex}
            matches={matches}
            onSelect={web.pick}
            cover={cover}
          />
          {picked && (
            <PersonCard
              ref={cover}
              organizationId={organizationId}
              person={picked}
              personHref={card.personHref}
              onClose={card.close}
            />
          )}
        </div>
      )}
    </main>
  )
}
