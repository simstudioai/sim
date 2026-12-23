import { useCallback, useSyncExternalStore } from 'react'
import {
  keepPreviousData,
  matchQuery,
  type Query,
  type QueryCache,
  type QueryClient,
  type QueryKey,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  getOrganizationHomeCalendarContract,
  getOrganizationHomeCalendarsContract,
  getOrganizationHomeEmailContract,
} from '@/lib/api/contracts/organization-home'
import { organizationHomeKeys } from '@/hooks/queries/utils/organization-home-keys'

/** Each read costs a request per thread at the member's mail provider. */
const EMAIL_STALE_TIME = 5 * 60 * 1000
/** A day's meetings change less often than a mailbox, and every day browsed is its own read. */
const CALENDAR_STALE_TIME = 5 * 60 * 1000
/** An account's calendars change rarely; opening Change calendar again shows the list at once. */
const CALENDAR_LIST_STALE_TIME = 10 * 60 * 1000

/** Whose reads these are, so the cache never serves one person's accounts to another. */
interface HomeWidgetViewer {
  organizationId: string
  userId: string
}

interface HomeWidgetQueryOptions {
  enabled: boolean
}

/**
 * The viewer's latest mail. Read only while Home shows the widget, and never again on focus: each
 * read costs the member's mail provider a request per thread.
 */
export function useOrganizationHomeEmail(
  { organizationId, userId }: HomeWidgetViewer,
  { enabled }: HomeWidgetQueryOptions
) {
  return useQuery({
    queryKey: organizationHomeKeys.email(organizationId, userId),
    queryFn: ({ signal }) =>
      requestJson(getOrganizationHomeEmailContract, { params: { id: organizationId }, signal }),
    enabled,
    staleTime: EMAIL_STALE_TIME,
    refetchOnWindowFocus: false,
  })
}

/**
 * `calendars` names the calendar picked for an account, by its credential; others read their
 * primary. Paging to another day keeps the last day on screen until the new one arrives.
 */
export function useOrganizationHomeCalendar(
  { organizationId, userId }: HomeWidgetViewer,
  date: string,
  timeZone: string,
  calendars: Readonly<Record<string, string>> | undefined,
  { enabled }: HomeWidgetQueryOptions
) {
  return useQuery({
    queryKey: organizationHomeKeys.calendar(organizationId, userId, date, timeZone, calendars),
    queryFn: ({ signal }) =>
      requestJson(getOrganizationHomeCalendarContract, {
        params: { id: organizationId },
        query: { date, timeZone, calendars },
        signal,
      }),
    enabled,
    staleTime: CALENDAR_STALE_TIME,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
  })
}

/** Each connected calendar account's calendars, read only once Change calendar is asked for. */
export function useOrganizationHomeCalendars(
  { organizationId, userId }: HomeWidgetViewer,
  { enabled }: HomeWidgetQueryOptions
) {
  return useQuery({
    queryKey: organizationHomeKeys.calendars(organizationId, userId),
    queryFn: ({ signal }) =>
      requestJson(getOrganizationHomeCalendarsContract, {
        params: { id: organizationId },
        signal,
      }),
    enabled,
    staleTime: CALENDAR_LIST_STALE_TIME,
    refetchOnWindowFocus: false,
  })
}

const EMAIL_REFUSED = 1
const CALENDAR_REFUSED = 2

/** Whether a Home read was refused outright (403/404), which hides its widget rather than failing it. */
export function isHomeReadRefused(error: unknown) {
  return isApiClientError(error) && (error.status === 403 || error.status === 404)
}

/**
 * Drops the cached refusals under `queryKey`. A refused widget is hidden, so its query has no
 * observer and an invalidation alone would neither refetch it nor clear the error: after a
 * connect or disconnect the widget would stay hidden until the cache expired.
 */
export function clearRefusedHomeReads(client: QueryClient, queryKey: QueryKey) {
  client.removeQueries({ queryKey, predicate: (query) => isHomeReadRefused(query.state.error) })
}

function anyRefused(cache: QueryCache, queryKey: QueryKey, exact = false) {
  return cache
    .findAll({ queryKey, exact })
    .some((query: Query) => isHomeReadRefused(query.state.error))
}

/**
 * Which account widgets the server refused (403/404) for this organization, read from the queries
 * the widgets already made, so the widget choices can drop one without a read of their own. Only
 * this viewer's Home queries wake it, not every cache event in the app.
 */
export function useOrganizationHomeRefusals({ organizationId, userId }: HomeWidgetViewer) {
  const cache = useQueryClient().getQueryCache()
  const subscribe = useCallback(
    (onChange: () => void) => {
      const viewer = { queryKey: organizationHomeKeys.viewer(organizationId, userId) }
      return cache.subscribe((event) => {
        if (matchQuery(viewer, event.query)) onChange()
      })
    },
    [cache, organizationId, userId]
  )
  const refused = useSyncExternalStore(
    subscribe,
    () =>
      (anyRefused(cache, organizationHomeKeys.email(organizationId, userId), true)
        ? EMAIL_REFUSED
        : 0) |
      (anyRefused(cache, organizationHomeKeys.calendarDays(organizationId, userId)) ||
      anyRefused(cache, organizationHomeKeys.calendars(organizationId, userId), true)
        ? CALENDAR_REFUSED
        : 0),
    () => 0
  )
  return { Email: (refused & EMAIL_REFUSED) !== 0, Calendar: (refused & CALENDAR_REFUSED) !== 0 }
}
