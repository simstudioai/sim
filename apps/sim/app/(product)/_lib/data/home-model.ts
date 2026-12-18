import type { IconName } from '@sim/emcn/catalog/icon-geometry'
import { FALLBACK_PROVIDER_MARK, providerMark } from '@sim/emcn/icon/provider-marks'
import type { RecentItem } from '@sim/emcn-platform/recent-items'
import { getWallClockParts, isValidTimezone, zonedWallClock } from '@sim/utils/timezone'
import type { SearchHistoryResponse } from '@/lib/api/contracts/knowledge/search-history'
import type { SearchIntegrationStatus } from '@/lib/api/contracts/knowledge/search-integrations'
import type { OrganizationActivitySummary } from '@/lib/api/contracts/organization-activity'
import type {
  HomeWidgetAccount,
  OrganizationHomeCalendar,
  OrganizationHomeCalendars,
  OrganizationHomeEmail,
} from '@/lib/api/contracts/organization-home'
import { assistantSearchSourceForProvider } from '@/lib/assistant-actions/providers'
import type { MemberIntegration } from '@/lib/credential-groups/member-integrations'
import {
  type CredentialGroupProvider,
  credentialGroupSignIn,
  getCredentialGroupProviderId,
} from '@/lib/credential-groups/providers'
import { requiresScopedRetrieval } from '@/lib/sim-search/live/policy-schema'
import type { EmailItem } from '@/app/(product)/_lib/data/models/home'
import { placeMeeting } from '@/app/(product)/_lib/shared/calendar-meeting'
import type {
  CalendarMeeting,
  HomeAccountView,
  HomeCalendarDay,
  HomeCalendarOption,
  HomeConnectOption,
  HomeSignIn,
  HomeWidgetState,
} from '@/app/(product)/_lib/shared/home'
import { groupRecentSources } from '@/app/(product)/_lib/shared/recent-sources'

interface HomeWidgetSource {
  /** The member inventory provider this widget draws on, so both surfaces agree by construction. */
  provider: string
  /** The credential provider the widget's read is allowed through. */
  credentialProvider: CredentialGroupProvider
  icon: IconName
}

/** Outlook appears twice on purpose: one Microsoft account serves both mail and calendar. */
export const HOME_EMAIL_SOURCES: readonly HomeWidgetSource[] = [
  { provider: 'gmail', credentialProvider: 'gmail', icon: 'I005' },
  { provider: 'outlook', credentialProvider: 'outlook', icon: 'I120' },
]
export const HOME_CALENDAR_SOURCES: readonly HomeWidgetSource[] = [
  { provider: 'google_calendar', credentialProvider: 'google-calendar', icon: 'I088' },
  { provider: 'outlook', credentialProvider: 'outlook', icon: 'I120' },
]

function accountView(
  account: MemberIntegration['accounts'][number],
  entry: MemberIntegration
): HomeAccountView {
  return {
    id: account.credentialId,
    label: account.displayName || entry.name,
    canReconnect: entry.reconnectAccountIds.includes(account.credentialId),
    ...(account.status === 'needs_reauth' ? { problem: 'needs_reauth' as const } : {}),
  }
}

export type HomeConnection =
  | Exclude<HomeWidgetState<never>, { status: 'ready' }>
  | { status: 'connected'; accounts: readonly HomeAccountView[] }

interface HomeConnectionInput {
  allowed: boolean
  /** Undefined until both the accounts and the policies have loaded. */
  entries: readonly MemberIntegration[] | undefined
  /** The widget's read answers to this list, so nothing outside it is shown or offered. */
  readableProviders: readonly CredentialGroupProvider[]
  /** A refusal means the viewer has no inventory; anything else can be retried. */
  failure: 'refused' | 'failed' | undefined
  retrying: boolean
  sources: readonly HomeWidgetSource[]
  /** The viewer's own accounts, whose sign-ins a connect option can start from. */
  viewerAccounts: readonly { credentialId: string; displayName: string; providerId: string }[]
}

/**
 * The two gates a widget's server read applies: the viewer's permission group, and a Search source's
 * content boundary, which a direct read would sidestep.
 */
export function toReadableProviders(
  assistantProviders: readonly CredentialGroupProvider[],
  policies: readonly SearchIntegrationStatus[]
): CredentialGroupProvider[] {
  return assistantProviders.filter((provider) => {
    const source = assistantSearchSourceForProvider(getCredentialGroupProviderId(provider))
    const policy = policies.find((candidate) => candidate.connectorType === source)?.policy
    return !(source && policy && requiresScopedRetrieval(source, policy))
  })
}

/**
 * The viewer's saved accounts that connecting `provider` can sign in as: those on its sign-in (any
 * Google service for Google Calendar, any Microsoft one for Outlook), one per email.
 */
function toSignIns(
  viewerAccounts: HomeConnectionInput['viewerAccounts'],
  provider: CredentialGroupProvider
): HomeSignIn[] {
  const signIn = credentialGroupSignIn(getCredentialGroupProviderId(provider))
  const byEmail = new Map<string, HomeSignIn>()
  for (const account of viewerAccounts) {
    const email = account.displayName.trim()
    const key = email.toLowerCase()
    if (email && !byEmail.has(key) && credentialGroupSignIn(account.providerId) === signIn)
      byEmail.set(key, { id: account.credentialId, email })
  }
  return [...byEmail.values()]
}

/** Where a widget stands before any provider is asked, from the member inventory alone. */
export function toHomeConnection({
  allowed,
  entries,
  readableProviders,
  failure,
  retrying,
  sources,
  viewerAccounts,
}: HomeConnectionInput): HomeConnection {
  if (!allowed || failure === 'refused') return { status: 'not_offered' }
  if (failure === 'failed') return { status: 'error', retrying }
  if (!entries) return { status: 'loading' }
  const readable = sources.filter((source) => readableProviders.includes(source.credentialProvider))
  const matched = readable.flatMap((source) => {
    const entry = entries.find((candidate) => candidate.provider === source.provider)
    return entry ? [{ source, entry }] : []
  })
  const accounts = matched.flatMap(({ entry }) =>
    entry.accounts.map((account) => accountView(account, entry))
  )
  if (accounts.length === 0) {
    const options: HomeConnectOption[] = matched.flatMap(({ source, entry }) => {
      const target = entry.connectionTarget
      return entry.ready && target && 'optionId' in target
        ? [
            {
              id: target.optionId,
              label: entry.name,
              icon: source.icon,
              signIns: toSignIns(viewerAccounts, source.credentialProvider),
            },
          ]
        : []
    })
    return options.length ? { status: 'not_connected', options } : { status: 'not_offered' }
  }
  return accounts.every((account) => account.problem === 'needs_reauth')
    ? { status: 'needs_reauth', accounts }
    : { status: 'connected', accounts }
}

/** The inventory says what is connected; the read says what actually answered just now. */
export function toReadAccounts(
  read: readonly HomeWidgetAccount[],
  connected: readonly HomeAccountView[]
): HomeAccountView[] {
  if (read.length === 0) return [...connected]
  return read.map((account) => ({
    id: account.credentialId,
    label: account.displayName,
    canReconnect: connected.some((view) => view.id === account.credentialId && view.canReconnect),
    ...(account.state === 'ready' ? {} : { problem: account.state }),
  }))
}

/** What a read's accounts amount to: `null` when at least one answered, so its data can show. */
export function settleReadAccounts(
  accounts: readonly HomeAccountView[]
):
  | { status: 'not_offered' }
  | { status: 'needs_reauth'; accounts: readonly HomeAccountView[] }
  | { status: 'error' }
  | null {
  if (accounts.some((account) => !account.problem)) return null
  if (accounts.every((account) => account.problem === 'not_offered'))
    return { status: 'not_offered' }
  const reauth = accounts.filter((account) => account.problem === 'needs_reauth')
  return reauth.length ? { status: 'needs_reauth', accounts: reauth } : { status: 'error' }
}

export function toEmailItems(email: OrganizationHomeEmail): EmailItem[] {
  return email.threads.map((thread) => ({
    id: `${thread.credentialId}:${thread.id}`,
    sender: thread.sender,
    subject: thread.subject,
    excerpt: thread.excerpt,
    receivedAt: Date.parse(thread.receivedAt),
    count: thread.messageCount,
    url: thread.url,
  }))
}

/** The picks a calendar read sends: the connected accounts' only, so a gone account's never travels. */
export function toCalendarPicks(
  stored: Readonly<Record<string, string>> | undefined,
  accounts: readonly HomeAccountView[]
): Record<string, string> | undefined {
  if (!stored) return undefined
  const picks = Object.fromEntries(
    accounts.flatMap((account) =>
      Object.hasOwn(stored, account.id) ? [[account.id, stored[account.id]]] : []
    )
  )
  return Object.keys(picks).length ? picks : undefined
}

/**
 * Change calendar's rows: each account's calendars, with the one Home reads for it shown. A pick the
 * account no longer lists marks its primary, which the day read falls back to.
 */
export function toCalendarOptions(
  read: OrganizationHomeCalendars,
  picks: Readonly<Record<string, string>> | undefined
): HomeCalendarOption[] {
  const labels = new Map(
    read.accounts.map((account) => [account.credentialId, account.displayName])
  )
  const listed = new Set(read.calendars.map(({ credentialId, id }) => `${credentialId}\n${id}`))
  return read.calendars.map((calendar) => {
    const picked =
      picks && Object.hasOwn(picks, calendar.credentialId)
        ? picks[calendar.credentialId]
        : undefined
    const pick =
      picked !== undefined && listed.has(`${calendar.credentialId}\n${picked}`) ? picked : undefined
    return {
      accountId: calendar.credentialId,
      accountLabel: labels.get(calendar.credentialId) ?? '',
      id: calendar.id,
      name: calendar.name,
      primary: calendar.primary,
      shown: pick === undefined ? calendar.primary : pick === calendar.id,
    }
  })
}

export function toCalendarDay(
  calendar: OrganizationHomeCalendar,
  day: { date: string; nowMinute: number | null; timeZone: string }
): HomeCalendarDay {
  const meetings: CalendarMeeting[] = []
  const allDay: HomeCalendarDay['allDay'][number][] = []
  for (const event of calendar.events) {
    const id = `${event.credentialId}:${event.id}`
    // A timed event filling the whole day would only be a card too tall to read.
    const fillsDay =
      event.startAt <= calendar.window.startAt && event.endAt >= calendar.window.endAt
    if (event.allDay || fillsDay) {
      allDay.push({ id, title: event.title, providerUrl: event.url })
      continue
    }
    meetings.push({
      id,
      title: event.title,
      ...placeMeeting(event, calendar.window, day.timeZone),
      providerUrl: event.url,
      people: event.people,
    })
  }
  return { date: day.date, nowMinute: day.nowMinute, status: 'ready', meetings, allDay }
}

export function localDate(instant: Date, timeZone: string): string {
  return zonedWallClock(instant, timeZone).slice(0, 10)
}

/**
 * "Tasks run" counts both things Sim ran on the organization's behalf: workflow runs and chat runs.
 * Buckets arrive as civil timestamps on the viewer's calendar days, one for every day in the window.
 */
export function toTaskPoints(summary: OrganizationActivitySummary) {
  return summary.series.map((point) => ({
    date: point.timestamp.slice(0, 10),
    value: point.workflowRuns + point.chatRuns,
  }))
}

/** A recent chip with every source it stands for, so removing it removes them all. */
export type CollapsedRecent = RecentItem & { urls: string[] }

export function toRecentItems(history: SearchHistoryResponse): CollapsedRecent[] {
  return groupRecentSources(history).map(({ source, label, urls }) => {
    const mark = source.connectorType ? providerMark(source.connectorType) : undefined
    return {
      id: source.url,
      label,
      href: source.url,
      icon: typeof mark === 'string' && mark !== FALLBACK_PROVIDER_MARK ? mark : undefined,
      urls,
    }
  })
}

/**
 * The cookie the product shell keeps the browser's time zone in, so the server greets Home in it on
 * first paint.
 */
export const TIME_ZONE_COOKIE = 'sim_time_zone'

/** The zone CloudFront places a request in: the server's guess until the browser names its own. */
const VIEWER_TIME_ZONE_HEADER = 'CloudFront-Viewer-Time-Zone'

/** A request's cookies and headers, as `next/headers` reads them. */
interface ZoneRequest {
  cookies: { get: (name: string) => { value: string } | undefined }
  headers: { get: (name: string) => string | null }
}

/**
 * The greeting the server can render before hydration: in the zone the browser last named, else the
 * one CloudFront places the request in, and none when neither is a valid zone.
 */
export function greetingInZone(nowMs: number, request: ZoneRequest): string {
  const timeZone = [
    request.cookies.get(TIME_ZONE_COOKIE)?.value,
    request.headers.get(VIEWER_TIME_ZONE_HEADER),
  ].find((zone) => zone && isValidTimezone(zone))
  return timeZone ? greetingAt(nowMs, timeZone) : ''
}

export function greetingAt(nowMs: number, timeZone: string): string {
  const { hour } = getWallClockParts(new Date(nowMs), timeZone)
  if (hour < 12) return 'Good morning'
  return hour < 18 ? 'Good afternoon' : 'Good evening'
}
