'use client'

import { useMemo, useState } from 'react'
import { useQueryStates } from 'nuqs'
import {
  boundedSearch,
  peopleParsers,
  peopleUrlKeys,
  serializePeopleView,
} from '@/lib/people/search-params'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { isRefusal } from '@/app/(product)/_lib/shared/query-view'
import { serializeSsoSettings } from '@/ee/sso/search-params'
import { usePeople, usePeopleChart, usePerson } from '@/hooks/queries/people'
import { useDebounce } from '@/hooks/use-debounce'
import { useIsMobile } from '@/hooks/use-is-mobile'

type PeoplePickerScope = 'roots' | 'members'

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

/** Who is viewing, and whether they may reach the provisioning settings. */
export function usePeopleViewer() {
  const surface = useOrganization()
  return {
    isAdmin: surface.viewer.isAdmin,
    canOpenProvisioningSettings: surface.settingsSections.includes('sso'),
    provisioningSettingsHref: serializeSsoSettings(surfaceHref(surface, '/settings/sso'), {
      tab: 'provisioning',
    }),
  }
}

/** Where People lives on this host. */
export function usePeoplePath(): string {
  return surfaceHref(useOrganization(), '/people')
}

/** Paginated directory search for the chart's pickers and for choosing a manager. */
export function usePeoplePicker(
  organizationId: string,
  scope?: PeoplePickerScope,
  excludeMemberId?: string
) {
  const [open, setOpen] = useState(false)
  const [term, setTerm] = useState('')
  const debounced = useDebounce(term.trim(), SEARCH_DEBOUNCE_MS)
  const query = usePeople(organizationId, debounced, '', { scope, enabled: open })
  const waiting = term.trim() !== debounced || query.isPlaceholderData
  const pages = waiting || query.isRefetchError ? undefined : query.data?.pages
  const people = useMemo(
    () =>
      (pages ?? []).flatMap((page) =>
        page.people.filter((person) => person.memberId !== excludeMemberId)
      ),
    [pages, excludeMemberId]
  )
  const options = useMemo(
    () =>
      people.map((person) => ({
        value: person.memberId,
        label: [person.name, person.title, person.email].filter(Boolean).join(' · '),
      })),
    [people]
  )
  return {
    people,
    options,
    onOpenChange: setOpen,
    search: {
      query: term,
      onQueryChange: (next: string) => setTerm(boundedSearch(next)),
      hasMore: query.hasNextPage && !waiting,
      loading: waiting || query.isFetching,
      error: waiting ? undefined : query.error?.message,
      onLoadMore: () => void query.fetchNextPage(),
      onRetry: () => void query.refetch(),
      emptyMessage:
        scope === 'roots' && !term.trim()
          ? 'No top-level teams with reporting lines yet'
          : 'No matching people',
    },
  }
}

const CHART_MAX_PAGE = 1_000_000

/**
 * The branch around the person in focus, with a page of their reports: four on a wide screen, one
 * on a phone. A page past the end shows the last one, as the server answers it.
 */
export function useOrgChart(organizationId: string) {
  const [origin, setView] = usePeopleUrl()
  const { focus, page } = origin
  const compact = useIsMobile()
  const size = compact ? 1 : 4
  const chart = usePeopleChart(
    organizationId,
    focus,
    Math.max(1, Math.min(page, CHART_MAX_PAGE)),
    size
  )
  const branch = isRefusal(chart.error) ? undefined : chart.data
  const pageCount = branch ? Math.max(1, Math.ceil(branch.totalReports / size)) : 1
  return {
    setView,
    focus,
    page,
    pageCount,
    compact,
    branch,
    error: chart.error,
    retry: () => void chart.refetch(),
    profileQuery: profileOriginQuery(origin, {
      view: 'chart',
      focus: branch?.person.memberId ?? focus,
      page: branch?.page ?? page,
    }),
  }
}

/** Whether any reporting line exists yet, and the first team to offer someone who has none. */
export function useChartRoots(organizationId: string, enabled = true) {
  const roots = usePeople(organizationId, '', '', { scope: 'roots', enabled })
  const firstTeam = roots.data?.pages[0]?.people[0]
  return {
    firstTeam,
    emptyOrganization: Boolean(roots.data) && !firstTeam,
    settled: !roots.isPending,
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
