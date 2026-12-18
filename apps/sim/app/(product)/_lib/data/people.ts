'use client'

import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { useQueryStates } from 'nuqs'
import {
  boundedSearch,
  peopleParsers,
  peopleUrlKeys,
  serializePeopleView,
} from '@/lib/people/search-params'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { buildPeopleTree, searchPeopleWeb } from '@/app/(product)/_lib/shared/people-web'
import { isRefusal } from '@/app/(product)/_lib/shared/query-view'
import { usePeopleGraph, usePerson } from '@/hooks/queries/people'

function usePeopleUrl() {
  return useQueryStates(peopleParsers, peopleUrlKeys)
}

type PeopleUrl = ReturnType<typeof usePeopleUrl>[0]
type PeopleUrlOverrides = { [Key in keyof PeopleUrl]?: PeopleUrl[Key] | null }

function profileOriginQuery(origin: PeopleUrl, overrides: PeopleUrlOverrides): string {
  return serializePeopleView({ ...origin, panel: null, ...overrides })
}

function peopleViewHref(
  peoplePath: string,
  origin: PeopleUrl,
  overrides: PeopleUrlOverrides
): string {
  return serializePeopleView(peoplePath, {
    ...origin,
    panel: null,
    ...overrides,
  })
}

/** Where People lives on this host. */
export function usePeoplePath(): string {
  return surfaceHref(useOrganization(), '/people')
}

const NO_MATCHES: readonly number[] = []

/**
 * The whole organization as one reporting tree, and who is picked, with their details card open:
 * the person the URL names, or, with no one named, the viewer. Arriving that way, by the People link
 * or a reload, writes the viewer into the URL in place, so it adds no history entry. Putting the card
 * away picks no one, recorded as the chart view with no one named; only a load of the page or the
 * People link, which names no view, turns that back into the viewer. A name the graph doesn't hold,
 * such as someone since removed, picks no one, as does a viewer with no place in the chart. Picking
 * someone and putting their card away are history entries, so Back retraces them. The search
 * spotlights matches without picking anyone.
 */
export function usePeopleWeb(organizationId: string) {
  const peoplePath = usePeoplePath()
  const [origin, setView] = usePeopleUrl()
  const graph = usePeopleGraph(organizationId)
  const data = graph.data
  const tree = useMemo(() => (data ? buildPeopleTree(data.people) : undefined), [data])
  const [putAway, setPutAway] = useState(false)
  const viewer = !origin.focus && (!putAway || origin.view !== 'chart') ? data?.viewerId : undefined
  const picked = origin.focus || viewer
  /** Who is picked; -1 for no one, or for someone the graph doesn't hold. */
  const focusIndex = (picked ? tree?.indexOf.get(picked) : undefined) ?? -1
  useEffect(() => {
    if (viewer) void setView({ view: 'chart', focus: viewer }, { history: 'replace' })
  }, [viewer, setView])

  const query = useDeferredValue(origin.search)
  const matches = useMemo(
    () => (data && query.trim() ? searchPeopleWeb(data.people, query) : NO_MATCHES),
    [data, query]
  )

  return {
    people: data?.people,
    tree,
    truncated: data?.truncated ?? false,
    focusIndex,
    matches,
    error: graph.error,
    retry: () => void graph.refetch(),
    search: {
      query: origin.search,
      onQueryChange: (next: string) => void setView({ search: boundedSearch(next) }),
    },
    /** Picks someone, opening their details card, and ends the search, as one history entry. */
    pick: (memberId: string) =>
      void setView(
        { view: 'chart', focus: memberId, page: null, search: null },
        { history: 'push' }
      ),
    card: {
      /** Puts the card away and picks no one, as a history entry Back undoes. */
      close: () => {
        setPutAway(true)
        void setView({ view: 'chart', focus: null, page: null }, { history: 'push' })
      },
      /** A link that picks someone, for the card's own people. */
      personHref: (memberId: string) =>
        peopleViewHref(peoplePath, origin, {
          view: 'chart',
          focus: memberId,
          page: null,
          search: null,
        }),
    },
  }
}

/** A person's details and first fifty reports, for the chart's details card. */
export function usePersonDetails(organizationId: string, memberId: string) {
  const query = usePerson(organizationId, memberId)
  const loadError = query.data && !isRefusal(query.error) ? null : query.error
  return {
    data: loadError ? undefined : query.data,
    error: loadError,
    retrying: query.isFetching,
    retry: () => void query.refetch(),
  }
}

export function usePersonProfile(organizationId: string, memberId: string) {
  const peoplePath = usePeoplePath()
  const [origin] = usePeopleUrl()
  const query = usePerson(organizationId, memberId)
  const loadError = query.data && !isRefusal(query.error) ? null : query.error
  const data = loadError ? undefined : query.data
  const originView = origin.view ?? 'directory'
  return {
    data,
    error: loadError,
    retrying: query.isFetching,
    retry: () => void query.refetch(),
    originView,
    originQuery: profileOriginQuery(origin, { view: originView }),
    chartHref: peopleViewHref(peoplePath, origin, {
      view: 'chart',
      focus: data?.person.memberId ?? memberId,
      page: origin.focus === data?.person.memberId ? origin.page : 1,
    }),
    departmentHref: peopleViewHref(peoplePath, origin, {
      view: 'directory',
      search: '',
      department: data?.person.departmentKey ? null : data?.person.department,
      departmentKey: data?.person.departmentKey ?? null,
    }),
    backHref: peopleViewHref(peoplePath, origin, { view: originView }),
    directoryHref: peopleViewHref(peoplePath, origin, { view: 'directory' }),
  }
}
