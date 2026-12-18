import { useQuery } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  getOrganizationHomeCalendarContract,
  getOrganizationHomeCalendarsContract,
  getOrganizationHomeEmailContract,
  getOrganizationHomeWorkspaceActivityContract,
  type OrganizationHomeWorkspaceActivity,
} from '@/lib/api/contracts/organization-home'
import { organizationHomeKeys } from '@/hooks/queries/utils/organization-home-keys'

/** Each read costs a request per thread at the member's mail provider, so focus re-reads are spaced. */
const EMAIL_STALE_TIME = 5 * 60 * 1000
/** A day's meetings change less often than a mailbox, and every day browsed is its own read. */
const CALENDAR_STALE_TIME = 5 * 60 * 1000
/** An account's calendars change rarely; opening Change calendar again shows the list at once. */
const CALENDAR_LIST_STALE_TIME = 10 * 60 * 1000
/** A run's state moves quickly, but no one is waiting on it to the second. */
const WORKSPACE_ACTIVITY_STALE_TIME = 30 * 1000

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

function hasRunningWorkspace(data: OrganizationHomeWorkspaceActivity | undefined) {
  return data?.workspaces.some((workspace) => workspace.status === 'running') ?? false
}

/**
 * Polls only while a run is on screen, so a finished one does not keep saying Running. Everything
 * else refreshes on focus, and a hidden tab polls nothing.
 */
export function useOrganizationHomeWorkspaceActivity(
  organizationId: string,
  { enabled }: HomeWidgetQueryOptions
) {
  return useQuery({
    queryKey: organizationHomeKeys.workspaceActivity(organizationId),
    queryFn: ({ signal }) =>
      requestJson(getOrganizationHomeWorkspaceActivityContract, {
        params: { id: organizationId },
        signal,
      }),
    enabled,
    staleTime: WORKSPACE_ACTIVITY_STALE_TIME,
    refetchOnWindowFocus: true,
    refetchInterval: (query) =>
      hasRunningWorkspace(query.state.data) ? WORKSPACE_ACTIVITY_STALE_TIME : false,
  })
}
