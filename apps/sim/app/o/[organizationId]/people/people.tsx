'use client'

import { Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { EmptyLine } from '@sim/emcn'
import { RefreshCw, Upload, Users } from '@sim/emcn/icons'
import dynamic from 'next/dynamic'
import { useQueryStates } from 'nuqs'
import { QueryLoadError } from '@/components/resource-states'
import type { SettingsAction } from '@/components/settings/settings-header'
import { LoadingStatus } from '@/components/ui'
import { readableData } from '@/lib/api/client/errors'
import { PEOPLE_GRAPH_MAX_PEOPLE } from '@/lib/api/contracts/people'
import { organizationRoutes } from '@/lib/navigation/paths'
import { PEOPLE_SEARCH_MAX_LENGTH } from '@/lib/people/validation'
import { PeopleImportModal } from '@/app/o/[organizationId]/people/people-import-modal'
import { buildPeopleTree, searchPeopleWeb } from '@/app/o/[organizationId]/people/people-tree'
import { PeopleWeb, type PeopleWebHandle } from '@/app/o/[organizationId]/people/people-web'
import { PersonCard } from '@/app/o/[organizationId]/people/person-card'
import {
  boundedSearch,
  peopleParsers,
  peopleUrlKeys,
  serializePeopleView,
} from '@/app/o/[organizationId]/people/search-params'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { usePeopleGraph } from '@/hooks/queries/people'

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
 * card. Picking someone, by a click, a card's link or Enter in the search, does the same for them;
 * closing the card picks no one. The search lights everyone who matches and flies to the best match.
 */
export function People({ organizationId }: PeopleProps) {
  const { viewer } = useOrganizationContext()
  const routes = organizationRoutes(organizationId)
  const [{ focus, search, panel }, setView] = useQueryStates(peopleParsers, peopleUrlKeys)
  const [importOpen, setImportOpen] = useState(false)
  const graph = usePeopleGraph(organizationId)
  const data = readableData(graph)
  const people = data?.people
  const tree = useMemo(() => (people ? buildPeopleTree(people) : undefined), [people])
  const chart = useRef<PeopleWebHandle>(null)
  const card = useRef<HTMLDivElement>(null)

  // Until the viewer puts their own card away, arriving with no one named picks them, written
  // into the URL in place so picking someone else and Back return to them.
  const [putAway, setPutAway] = useState(false)
  const viewerFocus = !focus && !putAway ? data?.viewerId : undefined
  useEffect(() => {
    if (viewerFocus) void setView({ focus: viewerFocus })
  }, [viewerFocus, setView])
  const picked = focus || viewerFocus
  /** Who is picked; -1 for no one, or for someone the graph doesn't hold. */
  const focusIndex = (picked ? tree?.indexOf.get(picked) : undefined) ?? -1

  const query = useDeferredValue(search)
  const matches = useMemo(
    () => (people && query.trim() ? searchPeopleWeb(people, query) : NO_MATCHES),
    [people, query]
  )

  const pick = (memberId: string) =>
    void setView({ focus: memberId, search: null }, { history: 'push' })
  const pickHref = (memberId: string) => serializePeopleView(routes.people, { focus: memberId })
  const profileHref = (memberId: string) =>
    `${routes.person(memberId)}${serializePeopleView({ focus: memberId })}`
  const close = () => {
    setPutAway(true)
    void setView({ focus: null }, { history: 'push' })
  }
  const pickFirstMatch = () => {
    const best = matches[0]
    if (best === undefined || !people) return
    if (best === focusIndex) {
      void setView({ search: null })
      chart.current?.show(best)
    } else pick(people[best].memberId)
  }

  const actions: SettingsAction[] = viewer.isAdmin
    ? [
        {
          id: 'sync',
          label: 'Sync directory',
          icon: RefreshCw,
          onSelect: () => void setView({ panel: 'sync' }, { history: 'push' }),
        },
        { id: 'import', label: 'Import', icon: Upload, onSelect: () => setImportOpen(true) },
      ]
    : []

  return (
    <Resource>
      <Resource.Header icon={Users} title='People' />
      <Resource.Options
        search={{
          value: search,
          maxLength: PEOPLE_SEARCH_MAX_LENGTH,
          onChange: (value) => void setView({ search: boundedSearch(value) }),
          onClearAll: () => void setView({ search: null }),
          onKeyDown: (event) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            pickFirstMatch()
          },
          placeholder: 'Search people…',
        }}
        aside={
          search.trim() &&
          people && (
            <span role='status' className='text-sm whitespace-nowrap text-[var(--text-muted)]'>
              {matches.length
                ? `${matches.length.toLocaleString()} ${matches.length === 1 ? 'person' : 'people'}`
                : 'No matching people'}
            </span>
          )
        }
        actions={actions}
      />
      {graph.error && <QueryLoadError query={graph} fallback="Couldn't load people" />}
      {data?.truncated && (
        <p className='shrink-0 px-4 pb-2 text-sm text-[var(--text-muted)] md:px-page-inline'>
          Showing the top {PEOPLE_GRAPH_MAX_PEOPLE.toLocaleString()} people by reporting level;
          people further down aren't in the chart or its search
        </p>
      )}
      {people && tree ? (
        people.length ? (
          <div className='relative flex min-h-0 flex-1'>
            {/* The card comes first so its box is in place when the chart frames people clear of it. */}
            <PersonCard
              ref={card}
              organizationId={organizationId}
              person={people[focusIndex]}
              pickHref={pickHref}
              profileHref={profileHref}
              onClose={close}
            />
            <PeopleWeb
              ref={chart}
              people={people}
              tree={tree}
              focusIndex={focusIndex}
              matches={matches}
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
      {importOpen && !panel && viewer.isAdmin && (
        <PeopleImportModal organizationId={organizationId} onClose={() => setImportOpen(false)} />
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
