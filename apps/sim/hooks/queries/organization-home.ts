import { useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  getOrganizationHomeCalendarContract,
  getOrganizationHomeCalendarsContract,
  getOrganizationHomeEmailContract,
} from '@/lib/api/contracts/organization-home'
import { organizationHomeKeys } from '@/hooks/queries/utils/organization-home-keys'

/** Each read costs a request per thread at the member's mail provider, so focus re-reads are spaced. */
const EMAIL_STALE_TIME = 5 * 60 * 1000
/** A day's meetings change less often than a mailbox, and every day browsed is its own read. */
const CALENDAR_STALE_TIME = 5 * 60 * 1000
/** An account's calendars change rarely; opening Change calendar again shows the list at once. */
const CALENDAR_LIST_STALE_TIME = 10 * 60 * 1000

interface HomeWidgetQueryOptions {
  enabled: boolean
}

/** Refreshes on focus once stale, in place of polling: the person is back to look at it. */
export function useOrganizationHomeEmail(
  organizationId: string,
  { enabled }: HomeWidgetQueryOptions
) {
  return useQuery({
    queryKey: organizationHomeKeys.email(organizationId),
    queryFn: ({ signal }) =>
      requestJson(getOrganizationHomeEmailContract, { params: { id: organizationId }, signal }),
    enabled,
    staleTime: EMAIL_STALE_TIME,
    refetchOnWindowFocus: true,
  })
}

/** `calendars` names the calendar picked for an account, by its credential; others read their primary. */
export function useOrganizationHomeCalendar(
  organizationId: string,
  date: string,
  timeZone: string,
  calendars: Readonly<Record<string, string>> | undefined,
  { enabled }: HomeWidgetQueryOptions
) {
  return useQuery({
    queryKey: organizationHomeKeys.calendar(organizationId, date, timeZone, calendars),
    queryFn: ({ signal }) =>
      requestJson(getOrganizationHomeCalendarContract, {
        params: { id: organizationId },
        query: { date, timeZone, calendars },
        signal,
      }),
    enabled,
    staleTime: CALENDAR_STALE_TIME,
    refetchOnWindowFocus: true,
  })
}

/** Each connected calendar account's calendars, read only once Change calendar is asked for. */
export function useOrganizationHomeCalendars(
  organizationId: string,
  { enabled }: HomeWidgetQueryOptions
) {
  return useQuery({
    queryKey: organizationHomeKeys.calendars(organizationId),
    queryFn: ({ signal }) =>
      requestJson(getOrganizationHomeCalendarsContract, {
        params: { id: organizationId },
        signal,
      }),
    enabled,
    staleTime: CALENDAR_LIST_STALE_TIME,
  })
}

const NO_REFUSALS = ''

/**
 * Which account widgets the server refused (403/404) for this organization, read from the queries
 * the widgets already made, so the widget choices can drop one without a read of their own.
 */
export function useOrganizationHomeRefusals(organizationId: string) {
  const cache = useQueryClient().getQueryCache()
  const snapshot = useSyncExternalStore(
    (onChange) => cache.subscribe(onChange),
    () =>
      cache
        .findAll({ queryKey: organizationHomeKeys.organization(organizationId) })
        .flatMap((query) => {
          const { error } = query.state
          if (!isApiClientError(error) || ![403, 404].includes(error.status)) return []
          return [query.queryKey[2] === 'email' ? 'Email' : 'Calendar']
        })
        .sort()
        .join(','),
    () => NO_REFUSALS
  )
  return { Email: snapshot.includes('Email'), Calendar: snapshot.includes('Calendar') }
}
