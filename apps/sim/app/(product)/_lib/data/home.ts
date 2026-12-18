'use client'

import { useEffect, useState } from 'react'
import { getErrorMessage } from '@sim/utils/errors'
import { addCalendarDays, getBrowserTimezone } from '@sim/utils/timezone'
import { useQueryState } from 'nuqs'
import { useSession } from '@/lib/auth/client'
import { memberIntegrationEntries } from '@/lib/credential-groups/member-integrations'
import { canReadMemberIntegrations } from '@/lib/credential-groups/member-integrations-access'
import { toast } from '@/lib/toast/sink'
import { useMinuteClock } from '@/app/(product)/_lib/data/clock'
import {
  type CollapsedRecent,
  greetingAt,
  HOME_CALENDAR_SOURCES,
  HOME_EMAIL_SOURCES,
  type HomeConnection,
  localDate,
  settleReadAccounts,
  TIME_ZONE_COOKIE,
  toCalendarDay,
  toCalendarOptions,
  toCalendarPicks,
  toEmailItems,
  toHomeConnection,
  toReadAccounts,
  toReadableProviders,
  toRecentItems,
  toTaskPoints,
} from '@/app/(product)/_lib/data/home-model'
import type { SavedSearchConnection } from '@/app/(product)/_lib/data/integration-handoff'
import { useIntegrationActions } from '@/app/(product)/_lib/data/integrations'
import type { EmailItem, HomeActions, HomeView } from '@/app/(product)/_lib/data/models/home'
import type { HomeWidget } from '@/app/(product)/_lib/data/models/shell'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import type { PlatformOrganization } from '@/app/(product)/_lib/data/organization-model'
import { wallClockMinute } from '@/app/(product)/_lib/shared/calendar-meeting'
import type {
  HomeAccountView,
  HomeActivityState,
  HomeCalendarChoice,
  HomeCalendarDay,
  HomeListState,
  HomeWidgetActions,
  HomeWidgetState,
} from '@/app/(product)/_lib/shared/home'
import { homeDayParam } from '@/app/(product)/_lib/shared/home-params'
import { isRefusal } from '@/app/(product)/_lib/shared/query-view'
import { MINUTE_MS } from '@/app/(product)/_lib/shared/time'
import { useOrganizationAccounts } from '@/hooks/queries/organization-accounts'
import { useOrganizationActivitySummary } from '@/hooks/queries/organization-activity'
import {
  useOrganizationHomeCalendar,
  useOrganizationHomeCalendars,
  useOrganizationHomeEmail,
} from '@/hooks/queries/organization-home'
import { useSearchActivity } from '@/hooks/queries/search-activity'
import { useRemoveSearchHistorySource, useSearchHistory } from '@/hooks/queries/search-history'
import { useSearchIntegrations } from '@/hooks/queries/search-integrations'
import { useDebounce } from '@/hooks/use-debounce'
import { useHydrated } from '@/hooks/use-hydrated'
import { useOrganizationHomeStore } from '@/stores/organization-home/store'

/** Long enough to fit the 7, 30 and 90 day chart windows in one read of daily buckets. */
const ACTIVITY_DAYS = 90
function currentMinute() {
  return Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS
}

function useHomeIntegrations(organization: PlatformOrganization) {
  const organizationId = organization.organization.id
  const allowed = canReadMemberIntegrations(organization)
  const accounts = useOrganizationAccounts(allowed ? organizationId : undefined)
  const policies = useSearchIntegrations(organizationId, { enabled: allowed })
  const entries =
    accounts.data && policies.data
      ? memberIntegrationEntries(accounts.data, policies.data)
      : undefined
  const error = accounts.error ?? policies.error
  const failure = !error
    ? undefined
    : isRefusal(error)
      ? ('refused' as const)
      : entries
        ? undefined
        : ('failed' as const)
  return {
    allowed,
    accounts,
    policies,
    entries,
    readableProviders: toReadableProviders(
      accounts.data?.assistantProviders ?? [],
      policies.data ?? []
    ),
    viewerAccounts: accounts.data?.viewerAccounts ?? [],
    failure,
    retrying: accounts.isFetching || policies.isFetching,
    retry: () => {
      if (!allowed) return
      void accounts.refetch()
      void policies.refetch()
    },
  }
}

/** An account the viewer saves by hand, opened in place for Home to render with `SavedAccountModal`. */
interface HomeSavedConnection {
  organizationId: string
  connection: SavedSearchConnection
  close: () => void
}

/** `allowed` is the member-integrations gate; without it the viewer has no inventory to read. */
function useConnectionActions(
  organizationId: string,
  allowed: boolean
): {
  actions: Omit<HomeWidgetActions, 'retry'>
  savedConnection: HomeSavedConnection | null
} {
  const { connecting, connect, reconnect, disconnect, savedConnection, closeSavedConnection } =
    useIntegrationActions(organizationId, { enabled: allowed })
  return {
    actions: {
      connect: connecting ? undefined : (optionId, signInId) => connect({ optionId }, signInId),
      reconnect: connecting ? undefined : reconnect,
      disconnect: async (credentialId) => {
        await disconnect(credentialId)
      },
    },
    savedConnection: savedConnection && {
      organizationId,
      connection: savedConnection,
      close: closeSavedConnection,
    },
  }
}

interface HomeWidgetRead<T> {
  state: HomeWidgetState<T>
  retry: () => void
}

/** A read with nothing to show yet: failed and maybe retrying, or still on its way. */
function withoutResult(read: {
  isError: boolean
  isFetching: boolean
}): { status: 'error'; retrying: boolean } | { status: 'loading' } {
  return read.isError ? { status: 'error', retrying: read.isFetching } : { status: 'loading' }
}

function useHomeEmail(
  organizationId: string,
  connection: HomeConnection,
  retryConnection: () => void,
  hidden: boolean
): HomeWidgetRead<readonly EmailItem[]> {
  const read = useOrganizationHomeEmail(organizationId, {
    enabled: connection.status === 'connected' && !hidden,
  })
  const retry = () => void read.refetch()
  if (connection.status !== 'connected') return { state: connection, retry: retryConnection }
  if (!read.data) return { state: withoutResult(read), retry }
  const accounts = toReadAccounts(read.data.accounts, connection.accounts)
  const settled = settleReadAccounts(accounts)
  if (settled?.status === 'error')
    return { state: { status: 'error', retrying: read.isFetching }, retry }
  return {
    state: settled ?? { status: 'ready', data: toEmailItems(read.data), accounts },
    retry,
  }
}

interface HomeClock {
  nowMs: number
  today: string
}

/** Paging through days only reads the day the viewer stops on: each read costs provider requests. */
const CALENDAR_DAY_SETTLE_MS = 250

interface HomeCalendarRead extends HomeWidgetRead<HomeCalendarDay> {
  calendars?: HomeCalendarChoice
}

/** A viewer's Home choices are kept under their user and organization, so two never share them. */
function useHomeViewerKey(organizationId: string): string | null {
  const userId = useSession().data?.user?.id
  return userId ? `${userId}:${organizationId}` : null
}

/**
 * The day's meetings, from the calendar picked for each account (its primary until one is picked).
 * Change calendar's list is read only once the widget's menu opens: it costs provider requests.
 */
function useHomeCalendar(
  organizationId: string,
  connection: HomeConnection,
  retryConnection: () => void,
  clock: HomeClock,
  selectedDay: string | null,
  timeZone: string,
  hidden: boolean
): HomeCalendarRead {
  const date = selectedDay ?? clock.today
  const settledDate = useDebounce(date, CALENDAR_DAY_SETTLE_MS)
  const viewer = useHomeViewerKey(organizationId)
  const stored = useOrganizationHomeStore((state) => (viewer ? state.calendars[viewer] : undefined))
  const setCalendar = useOrganizationHomeStore((state) => state.setCalendar)
  const [listing, setListing] = useState(false)
  const connected = connection.status === 'connected' && !hidden
  // Keyed by the shown day throughout: the header moves at once, a day already read shows at once,
  // and any other reads as loading until it settles.
  const read = useOrganizationHomeCalendar(
    organizationId,
    date,
    timeZone,
    connection.status === 'connected' ? toCalendarPicks(stored, connection.accounts) : undefined,
    { enabled: connected && settledDate === date }
  )
  const list = useOrganizationHomeCalendars(organizationId, { enabled: connected && listing })
  const retry = () => void read.refetch()
  if (connection.status !== 'connected') return { state: connection, retry: retryConnection }
  const calendars: HomeCalendarChoice | undefined = viewer
    ? {
        state: list.data
          ? { status: 'ready', items: toCalendarOptions(list.data, stored) }
          : withoutResult(list),
        open: () => setListing(true),
        choose: (calendar) =>
          setCalendar(viewer, calendar.accountId, calendar.primary ? null : calendar.id),
        retry: () => void list.refetch(),
      }
    : undefined
  const nowMinute = date === clock.today ? wallClockMinute(clock.nowMs, timeZone) : null
  const ready = (day: HomeCalendarDay, accounts: readonly HomeAccountView[]) => ({
    state: { status: 'ready' as const, data: day, accounts },
    retry,
    calendars,
  })
  const withoutData = (status: HomeCalendarDay['status'], accounts = connection.accounts) =>
    ready({ date, nowMinute, status, meetings: [], allDay: [] }, accounts)
  if (!read.data) return withoutData(read.isError ? 'error' : 'loading')
  const accounts = toReadAccounts(read.data.accounts, connection.accounts)
  const settled = settleReadAccounts(accounts)
  if (settled?.status === 'error') return withoutData('error', accounts)
  if (settled) return { state: settled, retry }
  return ready(toCalendarDay(read.data, { date, nowMinute, timeZone }), accounts)
}

/** Tasks run, behind the same gates as the settings section that shows them. */
function useHomeActivity(
  organization: PlatformOrganization,
  today: string,
  timeZone: string,
  hidden: boolean
): { state: HomeActivityState; retry: () => void } {
  const allowed = organization.settingsSections.includes('usage')
  const summary = useOrganizationActivitySummary(
    organization.organization.id,
    {
      preset: 'custom',
      startDate: addCalendarDays(today, 1 - ACTIVITY_DAYS),
      endDate: today,
      timezone: timeZone,
    },
    { enabled: allowed && !hidden }
  )
  const retry = () => void summary.refetch()
  if (!allowed || (summary.error && isRefusal(summary.error)))
    return { state: { status: 'hidden' }, retry }
  if (summary.data) return { state: { status: 'ready', points: toTaskPoints(summary.data) }, retry }
  return { state: withoutResult(summary), retry }
}

/** Searches: the viewer's own, across the channels Sim Search records, behind Search's own gate. */
function useHomeSearches(
  organization: PlatformOrganization,
  userId: string | undefined,
  today: string,
  timeZone: string,
  hidden: boolean
): { state: HomeActivityState; retry: () => void } {
  const allowed = organization.searchAccess.memberScoped
  const activity = useSearchActivity(
    organization.organization.id,
    userId,
    { startDate: addCalendarDays(today, 1 - ACTIVITY_DAYS), endDate: today, timezone: timeZone },
    { enabled: allowed && !hidden }
  )
  const retry = () => void activity.refetch()
  if (!allowed || (activity.error && isRefusal(activity.error)))
    return { state: { status: 'hidden' }, retry }
  if (activity.data)
    return {
      state: {
        status: 'ready',
        points: activity.data.series.map(({ date, searches }) => ({ date, value: searches })),
      },
      retry,
    }
  return { state: withoutResult(activity), retry }
}

/** The viewer's recent links, which Home and the chat panel's new tab list the same way (L547). */
export function useHomeRecents(organization: PlatformOrganization, userId: string | undefined) {
  const organizationId = organization.organization.id
  const allowed = organization.searchAccess.memberScoped
  const history = useSearchHistory(allowed ? organizationId : undefined, userId)
  const remove = useRemoveSearchHistorySource(organizationId, userId)
  const state: HomeListState<CollapsedRecent> = !allowed
    ? { status: 'ready', items: [] }
    : history.data
      ? { status: 'ready', items: toRecentItems(history.data) }
      : withoutResult(history)
  return {
    state,
    retry: () => void history.refetch(),
    remove: (id: string) =>
      remove.mutate(
        state.status === 'ready'
          ? (state.items.find((item) => item.id === id)?.urls ?? [id])
          : [id],
        {
          onError: (error) =>
            toast.error(getErrorMessage(error, 'That recent could not be removed.')),
        }
      ),
  }
}

const NO_WIDGETS: readonly HomeWidget[] = []

function isHomeWidget(widget: string): widget is HomeWidget {
  return widget === 'Activity' || widget === 'Email' || widget === 'Calendar'
}

interface HiddenHomeWidgets {
  hiddenWidgets: readonly HomeWidget[]
  setWidgetHidden: (widget: HomeWidget, hidden: boolean) => void
}

/**
 * The viewer's Customize Home choices in this organization, kept in this browser across reloads under
 * the legacy Home's key and cleared with the viewer's other data on sign-out. Null until the render is
 * past hydration, which Home's clock-dependent markup waits for, and the session names the viewer.
 */
export function useHiddenHomeWidgets(): HiddenHomeWidgets | null {
  const hydrated = useHydrated()
  const viewer = useHomeViewerKey(useOrganization().organization.id)
  const stored = useOrganizationHomeStore((state) =>
    viewer ? state.hiddenWidgets[viewer] : undefined
  )
  const setWidgetHidden = useOrganizationHomeStore((state) => state.setWidgetHidden)
  if (!hydrated || !viewer) return null
  return {
    hiddenWidgets: stored?.filter(isHomeWidget) ?? NO_WIDGETS,
    setWidgetHidden: (widget, hidden) => setWidgetHidden(viewer, widget, hidden),
  }
}

function firstNameOf(user: { name?: string | null; email?: string | null } | null | undefined) {
  return user?.name && user.name !== user.email ? user.name.split(/\s/u)[0] : undefined
}

/** The New link dialog that Recents' Add link opens. */
interface HomeNewLink {
  organizationId: string
  close: () => void
}

const TIME_ZONE_COOKIE_MAX_AGE_SECONDS = 31536000

/**
 * Names the browser's time zone to the server in `TIME_ZONE_COOKIE`. The product shell calls it on
 * every page, so whichever page a browser opens first, its next Home is greeted in its zone on first
 * paint.
 */
export function useTimeZoneCookie() {
  useEffect(() => {
    document.cookie = `${TIME_ZONE_COOKIE}=${encodeURIComponent(getBrowserTimezone())}; path=/; max-age=${TIME_ZONE_COOKIE_MAX_AGE_SECONDS}; samesite=lax`
  }, [])
}

/**
 * Home's view and actions. Every widget reads the same member inventory Connect reads,
 * so the two cannot disagree on what is offered. A hidden widget reads nothing.
 * Until hydration the greeting is the one the server rendered in the zone it could tell.
 */
export function useLiveHome(
  hiddenWidgets: readonly HomeWidget[],
  serverGreeting: string
): {
  view: HomeView
  actions: HomeActions
  savedConnection: HomeSavedConnection | null
  newLink: HomeNewLink | null
} {
  const organization = useOrganization()
  const { data: session } = useSession()
  const hydrated = useHydrated()
  const organizationId = organization.organization.id
  /** Before hydration the shared clock is unknown; Home renders nothing from it until then. */
  const nowMs = useMinuteClock() ?? currentMinute()
  const [timeZone] = useState(getBrowserTimezone)
  const [selectedDay, setSelectedDay] = useQueryState(homeDayParam.key, homeDayParam.parser)
  const today = localDate(new Date(nowMs), timeZone)
  const clock = { nowMs, today }

  const integrations = useHomeIntegrations(organization)
  const connectionFor = (sources: typeof HOME_EMAIL_SOURCES) =>
    toHomeConnection({ ...integrations, sources })
  const { actions: connectionActions, savedConnection } = useConnectionActions(
    organizationId,
    integrations.allowed
  )
  const email = useHomeEmail(
    organizationId,
    connectionFor(HOME_EMAIL_SOURCES),
    integrations.retry,
    hiddenWidgets.includes('Email')
  )
  const calendar = useHomeCalendar(
    organizationId,
    connectionFor(HOME_CALENDAR_SOURCES),
    integrations.retry,
    clock,
    selectedDay,
    timeZone,
    hiddenWidgets.includes('Calendar')
  )
  const activity = useHomeActivity(
    organization,
    today,
    timeZone,
    hiddenWidgets.includes('Activity')
  )
  const searches = useHomeSearches(
    organization,
    session?.user?.id,
    today,
    timeZone,
    hiddenWidgets.includes('Activity')
  )
  const recents = useHomeRecents(organization, session?.user?.id)
  const [addingLink, setAddingLink] = useState(false)
  const showDay = (day: string | null) =>
    void setSelectedDay(day === today ? null : day, { history: 'replace', scroll: false })

  return {
    view: {
      asOf: nowMs,
      greeting: hydrated ? greetingAt(nowMs, timeZone) : serverGreeting,
      firstName: firstNameOf(session?.user),
      /** Build counts the organization's runs; Search counts the viewer's own searches. */
      // Research and Search both chart the viewer's searches.
      activity: { Build: activity.state, Research: searches.state },
      email: email.state,
      calendar: calendar.state,
      recents: recents.state,
    },
    actions: {
      email: { ...connectionActions, retry: email.retry },
      calendar: { ...connectionActions, retry: calendar.retry, calendars: calendar.calendars },
      openEmail: (mail) => {
        if (mail.url) window.open(mail.url, '_blank', 'noopener,noreferrer')
      },
      changeDay: (delta) => {
        showDay(addCalendarDays(selectedDay ?? today, delta))
      },
      returnToToday: () => showDay(null),
      /** One chart shows either metric, so its Retry rereads whichever of the two failed. */
      retryActivity: () => {
        if (activity.state.status === 'error') activity.retry()
        if (searches.state.status === 'error') searches.retry()
      },
      retryRecents: recents.retry,
      removeRecent: recents.remove,
      addLink: organization.navFlags.simLinks ? () => setAddingLink(true) : undefined,
    },
    savedConnection,
    newLink: addingLink ? { organizationId, close: () => setAddingLink(false) } : null,
  }
}
