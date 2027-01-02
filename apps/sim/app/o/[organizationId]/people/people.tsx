'use client'

import { Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { activityListClass, Banner, Button, EmptyLine, isImeKeyEvent, Tooltip } from '@sim/emcn'
import { ChevronDown, ChevronUp, RefreshCw, Upload } from '@sim/emcn/icons'
import { formatCount } from '@sim/utils/formatting'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { QueryLoadError, ResourceNoResults } from '@/components/resource-states'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsListPagination } from '@/components/settings/settings-list-pagination'
import { LoadingStatus } from '@/components/ui'
import { readableData } from '@/lib/api/client/errors'
import { PEOPLE_GRAPH_MAX_PEOPLE } from '@/lib/api/contracts/people'
import { countLabel } from '@/lib/core/utils/count-label'
import { formatShortcut } from '@/lib/core/utils/platform'
import { organizationRoutes } from '@/lib/navigation/paths'
import { PEOPLE_SEARCH_MAX_LENGTH } from '@/lib/people/validation'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { PeopleImportModal } from '@/app/o/[organizationId]/people/people-import-modal'
import {
  buildPeopleSearchIndex,
  buildPeopleTree,
  searchPeople,
} from '@/app/o/[organizationId]/people/people-tree'
import { PeopleWeb, type PeopleWebHandle } from '@/app/o/[organizationId]/people/people-web'
import { PersonCard } from '@/app/o/[organizationId]/people/person-card'
import { PersonRow } from '@/app/o/[organizationId]/people/person-details'
import {
  peopleParsers,
  peopleUrlKeys,
  serializePeopleView,
} from '@/app/o/[organizationId]/people/search-params'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { usePeople, usePeopleGraph } from '@/hooks/queries/people'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useIsMobile } from '@/hooks/use-is-mobile'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

const DirectorySyncModal = dynamic(() =>
  import('@/app/o/[organizationId]/people/directory-sync-modal').then(
    (module) => module.DirectorySyncModal
  )
)

const NO_MATCHES: readonly number[] = []

interface PeopleProps {
  organizationId: string
}

/**
 * People: the whole organization as one chart, opening on the viewer with their card open, as if
 * they had picked themself. Someone with no place in the chart opens on its top levels with no
 * card. Picking someone, by a click or a card's link, does the same for them; closing the card
 * picks no one and puts keyboard focus back on them in the chart. The search lights everyone who
 * matches and flies to the best match, opening its team; Enter and Shift+Enter, or the arrows
 * beside the count, step through the matches the same way, and Enter on the only match picks it.
 * Over a chart cut short, it lists the server's matches instead, so anyone further down is found.
 * A phone opens on the viewer at a size that reads, with no card, since the card would cover it.
 */
export function People({ organizationId }: PeopleProps) {
  const { viewer } = useOrganizationContext()
  const router = useRouter()
  const routes = organizationRoutes(organizationId)
  const [{ focus, search, panel }, setView] = useQueryStates(peopleParsers, peopleUrlKeys)
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setView({ search: value }, options)
  )
  const graph = usePeopleGraph(organizationId)
  const data = readableData(graph)
  // Someone with no name goes by their address, in the chart, its search and the card alike.
  const people = useMemo(
    () => data?.people.map((person) => (person.name ? person : { ...person, name: person.email })),
    [data]
  )
  const tree = useMemo(() => (people ? buildPeopleTree(people) : undefined), [people])
  const chart = useRef<PeopleWebHandle>(null)
  const card = useRef<HTMLElement>(null)

  // Until the viewer puts their own card away, arriving with no one named picks them, written
  // into the URL in place so picking someone else and Back return to them. A phone only frames
  // them (`homeIndex`), since the card would cover the chart.
  const isMobile = useIsMobile()
  const [putAway, setPutAway] = useState(false)
  const [closedId, setClosedId] = useState<string | null>(null)
  const viewerFocus = !focus && !putAway && !isMobile ? data?.viewerId : undefined
  useEffect(() => {
    if (viewerFocus) void setView({ focus: viewerFocus })
  }, [viewerFocus, setView])
  const picked = focus || viewerFocus
  /** Who is picked; -1 for no one, or for someone the graph doesn't hold. */
  const focusIndex = (picked ? tree?.indexOf.get(picked) : undefined) ?? -1
  /** A link to someone the chart doesn't hold: a stale link, or someone past a chart cut short. */
  const missingFocus = focus && tree && !tree.indexOf.has(focus) ? focus : null
  /** Where the chart rests with no one picked: on a phone, the viewer at a size that reads. */
  const homeIndex =
    (isMobile && data?.viewerId ? tree?.indexOf.get(data.viewerId) : undefined) ?? -1

  const query = useDeferredValue(search).trim()
  const searchIndex = useMemo(() => people && buildPeopleSearchIndex(people), [people])
  const matches = useMemo(
    () => (searchIndex && query ? searchPeople(searchIndex, query) : NO_MATCHES),
    [searchIndex, query]
  )
  /** Which match Enter has stepped to, for the query it was stepped in; a new query starts over. */
  const [step, setStep] = useState({ query: '', at: 0 })
  const matchAt = step.query === query && step.at < matches.length ? step.at : 0
  const currentMatch = matches[matchAt] ?? -1
  // A chart cut short can't hold everyone, so its search asks the server; one with shortened text
  // asks it only when the chart finds no one, since the match may sit in the cut-off part. The
  // chart matches as the user types; the server is asked once the term settles.
  const searchesServer = Boolean(
    query && (data?.truncated || (data?.textCut && people && matches.length === 0))
  )
  const serverQuery = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const found = usePeople(organizationId, serverQuery, {
    enabled: searchesServer && serverQuery.length > 0,
  })
  const serverMatches = searchesServer
    ? readableData(found)?.pages.flatMap((page) => page.people)
    : undefined

  const pick = (memberId: string) =>
    void setView({ focus: memberId, search: null }, { history: 'push' })
  const pickHref = (memberId: string) => serializePeopleView(routes.people, { focus: memberId })
  const profileHref = (memberId: string) =>
    `${routes.person(memberId)}${serializePeopleView({ focus: memberId })}`
  /** The chart is capped, so anyone it doesn't hold opens their profile instead. */
  const inChart = (memberId: string) => tree?.indexOf.has(memberId) === true
  const personHref = (memberId: string) =>
    inChart(memberId) ? pickHref(memberId) : profileHref(memberId)
  const clearSearch = () => void setView({ search: null })
  const close = () => {
    setPutAway(true)
    setClosedId(picked || null)
    if (focusIndex >= 0) chart.current?.focus(focusIndex)
    void setView({ focus: null }, { history: 'push' })
  }
  const pickFirstMatch = () => {
    if (searchesServer) {
      // Until the current query's results arrive, the list still shows the last query's.
      if (serverQuery !== query || found.isPlaceholderData) return
      const first = serverMatches?.[0]
      if (!first) return
      if (tree?.indexOf.has(first.memberId)) pick(first.memberId)
      else router.push(profileHref(first.memberId))
      return
    }
    const best = matches[0]
    if (best === undefined || !people) return
    if (best === focusIndex) {
      void setView({ search: null })
      chart.current?.show(best)
    } else pick(people[best].memberId)
  }
  /** Enter steps to the next match and Shift+Enter the one before; with one match, Enter picks it. */
  const stepMatch = (backward: boolean) => {
    if (searchesServer || matches.length < 2) return pickFirstMatch()
    setStep({ query, at: (matchAt + (backward ? matches.length - 1 : 1)) % matches.length })
  }

  const actions: SettingsAction[] = viewer.isAdmin
    ? [
        {
          id: 'sync',
          label: 'Sync directory',
          icon: RefreshCw,
          onSelect: () => void setView({ panel: 'sync' }, { history: 'push' }),
        },
        {
          id: 'import',
          label: 'Import',
          icon: Upload,
          onSelect: () => void setView({ panel: 'import' }, { history: 'push' }),
        },
      ]
    : []

  return (
    <Resource>
      <Resource.Header title='People' />
      <Resource.Options
        search={{
          value: search,
          maxLength: PEOPLE_SEARCH_MAX_LENGTH,
          onChange: setSearch,
          onClearAll: clearSearch,
          onKeyDown: (event) => {
            if (event.key !== 'Enter' || isImeKeyEvent(event)) return
            event.preventDefault()
            stepMatch(event.shiftKey)
          },
          placeholder: 'Search people…',
        }}
        aside={
          query &&
          people &&
          !searchesServer && (
            // On a narrow bar the aside takes its own row, outset for a chip's inset: undo that.
            <span className='flex items-center gap-1 @max-4xl/toolbar:ml-2'>
              <span role='status' className='text-sm whitespace-nowrap text-[var(--text-muted)]'>
                {matches.length > 1 ? (
                  `${matchAt + 1} of ${countLabel(matches.length, 'person', 'people')}`
                ) : matches.length ? (
                  countLabel(matches.length, 'person', 'people')
                ) : (
                  <ResourceNoResults
                    noun='people'
                    search={search}
                    filterCount={0}
                    onClear={clearSearch}
                  />
                )}
              </span>
              {matches.length > 1 && (
                <>
                  <Tooltip.Root>
                    <Tooltip.Trigger asChild>
                      <Button
                        type='button'
                        variant='ghost'
                        size='icon-sm'
                        aria-label='Previous match'
                        onClick={() => stepMatch(true)}
                      >
                        <ChevronUp className='size-3.5' />
                      </Button>
                    </Tooltip.Trigger>
                    <Tooltip.Content>
                      <Tooltip.Shortcut
                        keys={formatShortcut('Enter', { shift: true, primary: false })}
                      >
                        Previous match
                      </Tooltip.Shortcut>
                    </Tooltip.Content>
                  </Tooltip.Root>
                  <Tooltip.Root>
                    <Tooltip.Trigger asChild>
                      <Button
                        type='button'
                        variant='ghost'
                        size='icon-sm'
                        aria-label='Next match'
                        onClick={() => stepMatch(false)}
                      >
                        <ChevronDown className='size-3.5' />
                      </Button>
                    </Tooltip.Trigger>
                    <Tooltip.Content>
                      <Tooltip.Shortcut keys={formatShortcut('Enter', { primary: false })}>
                        Next match
                      </Tooltip.Shortcut>
                    </Tooltip.Content>
                  </Tooltip.Root>
                </>
              )}
            </span>
          )
        }
        actions={actions}
      />
      {graph.error && <QueryLoadError query={graph} fallback="Couldn't load people" />}
      {data?.truncated && (
        <Banner
          role='status'
          text={`Showing the top ${formatCount(PEOPLE_GRAPH_MAX_PEOPLE)} people by reporting level. Search finds everyone`}
        />
      )}
      {missingFocus && !searchesServer && (
        <Banner
          role='status'
          text="This person isn't in the chart"
          actionLabel='Open profile'
          onAction={() => router.push(profileHref(missingFocus))}
        />
      )}
      {searchesServer ? (
        <div className='min-h-0 flex-1 overflow-y-auto px-4 pb-4 md:px-page-inline'>
          {found.error && !found.isFetchNextPageError && (
            <QueryLoadError query={found} fallback="Couldn't search people" />
          )}
          {serverMatches?.length === 0 ? (
            <EmptyLine>
              <ResourceNoResults
                noun='people'
                search={serverQuery}
                filterCount={0}
                onClear={clearSearch}
              />
            </EmptyLine>
          ) : serverMatches ? (
            <>
              <ul className={activityListClass}>
                {serverMatches.map((person) => (
                  <PersonRow
                    key={person.memberId}
                    person={person}
                    href={personHref(person.memberId)}
                  />
                ))}
              </ul>
              <SettingsListPagination
                hasNextPage={found.hasNextPage && !found.isPlaceholderData}
                isFetchingNextPage={found.isFetchingNextPage}
                isFetchNextPageError={found.isFetchNextPageError}
                error={found.error}
                fetchNextPage={found.fetchNextPage}
                fallback="Couldn't load more people"
              />
            </>
          ) : (
            !found.error && <LoadingStatus>Searching people…</LoadingStatus>
          )}
        </div>
      ) : people && tree ? (
        people.length ? (
          // On a window wider than the page's column, the stage keeps to the column plus the
          // chart's 3rem fade, as it does on a narrower one where the gutter is that 3rem.
          <div className='@container/stage relative flex min-h-0 flex-1 md:px-[calc(var(--spacing-page-inline)-3rem)]'>
            {/* The card comes first so its box is in place when the chart frames people clear of
                it; it still sits at the chart's end. */}
            {people[focusIndex] && (
              <PersonCard
                ref={card}
                organizationId={organizationId}
                person={people[focusIndex]}
                personHref={personHref}
                onPick={pick}
                inChart={inChart}
                profileHref={profileHref}
                onClose={close}
              />
            )}
            <PeopleWeb
              ref={chart}
              people={people}
              tree={tree}
              focusIndex={focusIndex}
              homeIndex={homeIndex}
              matches={matches}
              currentMatch={currentMatch}
              keepOpen={(closedId ? tree.indexOf.get(closedId) : undefined) ?? -1}
              onSelect={pick}
              cover={card}
            />
          </div>
        ) : (
          <EmptyLine inset='page'>No people yet</EmptyLine>
        )
      ) : (
        !graph.error && <LoadingStatus>Loading people…</LoadingStatus>
      )}
      {panel === 'import' && viewer.isAdmin && (
        <PeopleImportModal
          organizationId={organizationId}
          onClose={() => void setView({ panel: null })}
        />
      )}
      {panel === 'sync' && viewer.isAdmin && (
        <Suspense fallback={null}>
          <DirectorySyncModal
            key={organizationId}
            organizationId={organizationId}
            onClose={() => void setView({ panel: null })}
          />
        </Suspense>
      )}
    </Resource>
  )
}
