import { mapWithConcurrency } from '@sim/utils/concurrency'
import { toArray, toRecord } from '@sim/utils/object'
import {
  compareStrings,
  isValidEmailSyntax,
  normalizeEmail,
  truncateAtCodePoint,
} from '@sim/utils/string'
import type {
  OrganizationHomeCalendar,
  OrganizationHomeCalendars,
  OrganizationHomeEmail,
} from '@/lib/api/contracts/organization-home'
import { secureFetchWithValidation } from '@/lib/core/security/input-validation.server'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { hasRateLimitEvidence } from '@/lib/knowledge/documents/utils'
import {
  HOME_CALENDAR_EVENT_LIMIT,
  HOME_CALENDAR_ID_LIMIT,
  HOME_CALENDAR_LIST_LIMIT,
  HOME_EMAIL_THREAD_LIMIT,
  HOME_ITEM_ID_LIMITS,
  HOME_TEXT_LIMITS,
} from '@/lib/organizations/home/limits'
import { gmailThreadUrl } from '@/connectors/gmail/mailbox'
import {
  isGoogleQuotaReason,
  readGoogleErrorDetails,
} from '@/connectors/google-workspace/api-errors'
import { gmailGetThreadV2Tool } from '@/tools/gmail/get_thread'
import { gmailListThreadsV2Tool } from '@/tools/gmail/list_threads'
import { listV2Tool as googleCalendarListTool } from '@/tools/google_calendar/list'
import { listCalendarsV2Tool as googleCalendarListCalendarsTool } from '@/tools/google_calendar/list_calendars'
import { flattenGraphEvent } from '@/tools/outlook/calendar-utils'
import { outlookCalendarListEventsTool } from '@/tools/outlook/calendar_list_events'
import { outlookListCalendarsTool } from '@/tools/outlook/list_calendars'
import { outlookReadTool } from '@/tools/outlook/read'
import type { CleanedOutlookEvent, GraphEvent, OutlookMessage } from '@/tools/outlook/types'
import { cleanOutlookMessage } from '@/tools/outlook/utils'
import type { ToolConfig } from '@/tools/types'

const REQUEST_TIMEOUT_MS = 10_000
const RESPONSE_MAX_BYTES = 4 * 1024 * 1024
const GMAIL_THREAD_CONCURRENCY = 5
// Each read asks only for what its widget shows, so no mail body, event description, or
// attendee list is ever fetched.
const GMAIL_THREAD_FIELDS = [
  ['metadataHeaders', 'From'],
  ['metadataHeaders', 'Subject'],
  ['metadataHeaders', 'Date'],
] as const
const OUTLOOK_EVENT_FIELDS = [
  ['$select', 'id,subject,start,end,isAllDay,isCancelled,webLink'],
] as const
const GOOGLE_EVENT_FIELDS = [
  ['fields', 'items(id,status,summary,start,end,htmlLink),nextPageToken,nextSyncToken,timeZone'],
] as const
const UNKNOWN_SENDER = 'Unknown sender'
const NO_SUBJECT = '(No subject)'

/**
 * The tools whose requests each read below sends. A widget runs a read only when the viewer's
 * permission group denies none of them, so `deniedTools` binds Home as it binds the assistant.
 */
export const HOME_READ_TOOL_IDS = {
  gmailThreads: [gmailListThreadsV2Tool.id, gmailGetThreadV2Tool.id],
  outlookMessages: [outlookReadTool.id],
  googleCalendarDay: [googleCalendarListTool.id],
  outlookCalendarDay: [outlookCalendarListEventsTool.id],
  googleCalendars: [googleCalendarListCalendarsTool.id],
  outlookCalendars: [outlookListCalendarsTool.id],
} as const

type HomeProviderFailure =
  /** The provider rejected this access token; a refreshed one may still work. */
  | 'token_rejected'
  /** The provider refuses this grant until the member connects again. */
  | 'needs_reauth'
  | 'unavailable'

/** Carries a classification only: a provider's response text never leaves this module. */
export class HomeProviderReadError extends Error {
  constructor(
    readonly failure: HomeProviderFailure,
    readonly httpStatus?: number
  ) {
    super(`Home provider read failed: ${failure}`)
    this.name = 'HomeProviderReadError'
  }
}

/** One thread as the Email widget lists it, before the use case names its account. */
export type HomeEmailThread = Omit<OrganizationHomeEmail['threads'][number], 'credentialId'>

/** One event as the Calendar widget draws it, before the use case names its account. */
export type HomeCalendarEvent = Omit<OrganizationHomeCalendar['events'][number], 'credentialId'>

export type HomeCalendarWindow = OrganizationHomeCalendar['window']

/** One calendar an account can read events on, as Change calendar lists it. */
export type HomeCalendarOption = Omit<
  OrganizationHomeCalendars['calendars'][number],
  'credentialId'
>

interface ProviderReadInput {
  accessToken: string
  signal: AbortSignal
}

/**
 * One provider GET under the widget's bounds: nothing follows a redirect with the token, a response
 * past the byte limit fails rather than filling memory, and a failure carries only its class.
 */
async function providerGet(target: string, headers: Record<string, string>, signal: AbortSignal) {
  const response = await secureFetchWithValidation(target, {
    profile: 'configuredEndpoint',
    method: 'GET',
    headers,
    signal,
    timeout: REQUEST_TIMEOUT_MS,
    maxResponseBytes: RESPONSE_MAX_BYTES,
    maxRedirects: 0,
    acceptCompressed: true,
  })
  if (response.ok) return response
  const body = await response.text().catch(() => '')
  if (response.status === 401) throw new HomeProviderReadError('token_rejected', 401)
  // Google reports quota as a 403 reason in the body, which reconnecting would not fix.
  const { reasons } = await readGoogleErrorDetails(new Response(body))
  if (
    response.status === 403 &&
    !hasRateLimitEvidence(response.headers) &&
    !reasons.some(isGoogleQuotaReason)
  )
    throw new HomeProviderReadError('needs_reauth', 403)
  throw new HomeProviderReadError('unavailable', response.status)
}

/**
 * Sends a tool's own request through {@link providerGet}. The tool's URL and headers are reused, with
 * the `narrowing` parameters added.
 */
function requestTool<P>(
  tool: Pick<ToolConfig<P, unknown>, 'request'>,
  params: P,
  signal: AbortSignal,
  narrowing: readonly (readonly [string, string])[] = []
) {
  const { url, headers } = tool.request
  let target: URL
  try {
    target = new URL(typeof url === 'function' ? url(params) : url)
  } catch {
    // An id the provider's URL cannot carry (a stale calendar pick): the request itself is bad.
    throw new HomeProviderReadError('unavailable', 400)
  }
  for (const [name, value] of narrowing) target.searchParams.append(name, value)
  return providerGet(target.toString(), headers(params), signal)
}

async function runTool<P, R>(
  tool: ToolConfig<P, R>,
  params: P,
  signal: AbortSignal,
  narrowing?: readonly (readonly [string, string])[]
): Promise<R> {
  const response = await requestTool(tool, params, signal, narrowing)
  if (!tool.transformResponse) throw new HomeProviderReadError('unavailable')
  return tool.transformResponse(
    new Response(await response.arrayBuffer(), { status: response.status }),
    params,
    { signal }
  )
}

const ELLIPSIS = '…'

/** A provider id a row can be keyed and linked by; any other drops the row, not the whole read. */
function usableId(id: string | null | undefined, limit: number): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= limit
}

function bounded(value: string | null | undefined, limit: number) {
  return truncateAtCodePoint((value ?? '').trim(), limit - ELLIPSIS.length, ELLIPSIS)
}

/** Longer than any real mailbox header, and short enough that parsing one stays cheap. */
const FROM_HEADER_LIMIT = 1024

/** The display name from an RFC 5322 mailbox: `Ada Lovelace <ada@example.com>` reads as Ada. */
function senderName(from: string | null | undefined) {
  const mailbox = (from ?? '').slice(0, FROM_HEADER_LIMIT).trim()
  const named = /^"?([^"<]+?)"?\s*<[^>]*>$/.exec(mailbox)?.[1]?.trim()
  return bounded(named || mailbox.replace(/^<|>$/g, ''), HOME_TEXT_LIMITS.name)
}

function isoOrNull(value: string | null | undefined) {
  const time = value ? Date.parse(value) : Number.NaN
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

const GMAIL_PROFILE_URL =
  'https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=emailAddress'

/** The address thread links open as, read with the same token and bounds as the listing. */
async function readGmailMailbox({ accessToken, signal }: ProviderReadInput) {
  const response = await providerGet(
    GMAIL_PROFILE_URL,
    { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    signal
  )
  const address = toRecord(await response.json()).emailAddress
  if (typeof address !== 'string' || !isValidEmailSyntax(address))
    throw new HomeProviderReadError('unavailable')
  return normalizeEmail(address)
}

/** An account's inbox listing, newest first, and how far through it a read has come. */
export interface GmailThreadCursor {
  mailbox: string
  unreadThreadIds: string[]
}

/** Lists the inbox and reads its first `count` threads, leaving the rest for {@link readMoreGmailThreads}. */
export async function readGmailThreads({
  accessToken,
  signal,
  count,
}: ProviderReadInput & { count: number }): Promise<{
  threads: HomeEmailThread[]
  cursor: GmailThreadCursor
}> {
  const [list, mailbox] = await Promise.all([
    runTool(
      gmailListThreadsV2Tool,
      { accessToken, labelIds: 'INBOX', maxResults: HOME_EMAIL_THREAD_LIMIT },
      signal
    ),
    readGmailMailbox({ accessToken, signal }),
  ])
  if (!list.success) throw new HomeProviderReadError('unavailable')
  const cursor: GmailThreadCursor = {
    mailbox,
    unreadThreadIds: list.output.threads
      .slice(0, HOME_EMAIL_THREAD_LIMIT)
      .map((thread) => thread.id)
      .filter((id) => usableId(id, HOME_ITEM_ID_LIMITS.email)),
  }
  return { threads: await readMoreGmailThreads({ accessToken, signal, cursor, count }), cursor }
}

/** Reads the next `count` listed threads, one request each, and advances the cursor past them. */
export async function readMoreGmailThreads({
  accessToken,
  signal,
  cursor,
  count,
}: ProviderReadInput & { cursor: GmailThreadCursor; count: number }): Promise<HomeEmailThread[]> {
  const { mailbox } = cursor
  const threads = await mapWithConcurrency(
    cursor.unreadThreadIds.slice(0, count),
    GMAIL_THREAD_CONCURRENCY,
    async (id) => {
      const thread = await runTool(
        gmailGetThreadV2Tool,
        { accessToken, threadId: id, format: 'metadata' },
        signal,
        GMAIL_THREAD_FIELDS
      )
      if (!thread.success) throw new HomeProviderReadError('unavailable')
      const messages = thread.output.messages
      const latest = messages[messages.length - 1]
      const receivedAt = isoOrNull(latest?.date)
      if (!latest || !receivedAt) return null
      return {
        id,
        sender: senderName(latest.from) || UNKNOWN_SENDER,
        subject: bounded(latest.subject, HOME_TEXT_LIMITS.title) || NO_SUBJECT,
        receivedAt,
        ...(messages.length > 1 ? { messageCount: messages.length } : {}),
        url: gmailThreadUrl(id, mailbox),
      }
    }
  )
  // Only a read that worked moves on: a refused token repeats these same threads with a fresh one.
  cursor.unreadThreadIds.splice(0, count)
  return threads.filter((thread) => thread !== null)
}

interface MergedMailRow {
  credentialId: string
  receivedAt: string
}

/**
 * How many more threads each account must give up before the newest `limit` rows of the merge are
 * certain, given that a listing runs newest first. An account is done once its oldest row read so
 * far falls at or below the last row that would show, because nothing further down can displace it.
 */
export function gmailThreadsStillNeeded(
  rows: readonly MergedMailRow[],
  cursors: ReadonlyMap<string, GmailThreadCursor>,
  limit: number
): Map<string, number> {
  const shown = [...rows]
    .sort((left, right) => compareStrings(right.receivedAt, left.receivedAt))
    .slice(0, limit)
  const lastShown = shown.length === limit ? shown[limit - 1].receivedAt : undefined
  const open = limit - shown.length
  const wanting = [...cursors]
    .filter(([, cursor]) => cursor.unreadThreadIds.length > 0)
    .flatMap(([credentialId]) => {
      const oldest = rows
        .filter((row) => row.credentialId === credentialId)
        .map((row) => row.receivedAt)
        .sort(compareStrings)[0]
      if (lastShown && oldest && compareStrings(oldest, lastShown) <= 0) return []
      const displaceable = oldest
        ? shown.filter((row) => compareStrings(row.receivedAt, oldest) < 0).length
        : shown.length
      return [{ credentialId, slots: open + displaceable }]
    })
  return new Map(
    wanting.map(({ credentialId, slots }) => [
      credentialId,
      Math.max(1, Math.ceil(slots / wanting.length)),
    ])
  )
}

/**
 * Latest messages in the Outlook inbox, as many as the Email widget shows. This is the listing
 * `outlook_read` sends, read directly because that tool stops at ten messages a page. Graph does not
 * group these into threads here.
 */
export async function readOutlookMessages({
  accessToken,
  signal,
}: ProviderReadInput): Promise<HomeEmailThread[]> {
  const response = await providerGet(
    new URL(
      microsoftGraphUrl(
        `/v1.0/me/mailFolders/inbox/messages?$top=${HOME_EMAIL_THREAD_LIMIT}&$orderby=receivedDateTime desc&$select=id,subject,from,sender,receivedDateTime,webLink`
      )
    ).toString(),
    { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    signal
  )
  const messages = toArray<OutlookMessage>(toRecord(await response.json()).value)
    .slice(0, HOME_EMAIL_THREAD_LIMIT)
    .map(cleanOutlookMessage)
  return messages.flatMap((message) => {
    const receivedAt = isoOrNull(message.receivedDateTime)
    if (!receivedAt || !usableId(message.id, HOME_ITEM_ID_LIMITS.email)) return []
    return [
      {
        id: message.id,
        sender:
          bounded(
            message.from?.name || message.from?.address || message.sender?.name,
            HOME_TEXT_LIMITS.name
          ) || UNKNOWN_SENDER,
        subject: bounded(message.subject, HOME_TEXT_LIMITS.title) || NO_SUBJECT,
        receivedAt,
        url:
          httpsUrl(message.webLink) ??
          `https://outlook.office.com/mail/inbox/id/${encodeURIComponent(message.id)}`,
      },
    ]
  })
}

function httpsUrl(value: string | null | undefined) {
  return value?.startsWith('https://') && value.length <= 2048 && URL.canParse(value)
    ? value
    : undefined
}

interface CalendarReadInput extends ProviderReadInput {
  window: HomeCalendarWindow
  /** The calendar the member picked for this account; absent, its primary one is read. */
  calendarId?: string
}

/** Primary first, then in the provider's own order, which is the order its calendar app lists. */
function calendarOptions(
  calendars: readonly { id: string | null; name: string | null; primary: boolean }[]
): HomeCalendarOption[] {
  return calendars
    .flatMap(({ id, name, primary }) =>
      id && id.length <= HOME_CALENDAR_ID_LIMIT
        ? [{ id, name: bounded(name, HOME_TEXT_LIMITS.title) || 'Untitled calendar', primary }]
        : []
    )
    .sort((left, right) => Number(right.primary) - Number(left.primary))
    .slice(0, HOME_CALENDAR_LIST_LIMIT)
}

/** The Google calendars the member can read events on; hidden ones stay out, as in Google Calendar. */
export async function listGoogleCalendars({
  accessToken,
  signal,
}: ProviderReadInput): Promise<HomeCalendarOption[]> {
  const { output } = await runTool(
    googleCalendarListCalendarsTool,
    { accessToken, minAccessRole: 'reader', maxResults: HOME_CALENDAR_LIST_LIMIT },
    signal
  )
  return calendarOptions(
    output.calendars.map((calendar) => ({
      id: calendar.id,
      name: calendar.summary,
      primary: calendar.primary === true,
    }))
  )
}

/** The mailbox's Outlook calendars, its default one first. */
export async function listOutlookCalendars({
  accessToken,
  signal,
}: ProviderReadInput): Promise<HomeCalendarOption[]> {
  const { output } = await runTool(outlookListCalendarsTool, { accessToken }, signal)
  return calendarOptions(
    output.results.map((calendar) => ({
      id: calendar.id,
      name: calendar.name,
      primary: calendar.isDefaultCalendar === true,
    }))
  )
}

/** One day of the member's picked Google calendar, or their primary one, with recurrences expanded. */
export async function readGoogleCalendarDay({
  accessToken,
  signal,
  window,
  calendarId = 'primary',
}: CalendarReadInput): Promise<HomeCalendarEvent[]> {
  const { output } = await runTool(
    googleCalendarListTool,
    {
      accessToken,
      calendarId,
      timeMin: window.startAt,
      timeMax: window.endAt,
      maxResults: HOME_CALENDAR_EVENT_LIMIT,
      orderBy: 'startTime',
    },
    signal,
    GOOGLE_EVENT_FIELDS
  )
  return output.events.flatMap((event) => {
    if (event.status === 'cancelled' || !usableId(event.id, HOME_ITEM_ID_LIMITS.event)) return []
    const allDay = Boolean(event.start.date)
    const startAt = allDay ? window.startAt : isoOrNull(event.start.dateTime)
    const endAt = allDay ? window.endAt : isoOrNull(event.end.dateTime)
    if (!startAt || !endAt) return []
    return [
      {
        id: event.id,
        title: bounded(event.summary, HOME_TEXT_LIMITS.title) || 'Untitled event',
        allDay,
        startAt,
        endAt,
        url: httpsUrl(event.htmlLink),
      },
    ]
  })
}

/** Graph answers in UTC unless asked otherwise, and no other zone is ever requested here. */
function graphInstant(value: CleanedOutlookEvent['start']) {
  return value?.timeZone === 'UTC' && value.dateTime ? isoOrNull(`${value.dateTime}Z`) : null
}

/** One day of the mailbox's picked or default Outlook calendar, cancelled occurrences removed. */
export async function readOutlookCalendarDay({
  accessToken,
  signal,
  window,
  calendarId,
}: CalendarReadInput): Promise<HomeCalendarEvent[]> {
  const response = await requestTool(
    outlookCalendarListEventsTool,
    {
      accessToken,
      calendarId,
      startDateTime: window.startAt,
      endDateTime: window.endAt,
      maxResults: HOME_CALENDAR_EVENT_LIMIT,
    },
    signal,
    OUTLOOK_EVENT_FIELDS
  )
  const rows = toArray<GraphEvent & { isCancelled?: boolean }>(
    toRecord(await response.json()).value
  )
  return rows.flatMap((row) => {
    if (row.isCancelled) return []
    const event = flattenGraphEvent(row)
    if (!usableId(event.id, HOME_ITEM_ID_LIMITS.event)) return []
    const allDay = event.isAllDay === true
    const startAt = allDay ? window.startAt : graphInstant(event.start)
    const endAt = allDay ? window.endAt : graphInstant(event.end)
    if (!startAt || !endAt) return []
    return [
      {
        id: event.id,
        title: bounded(event.subject, HOME_TEXT_LIMITS.title) || 'Untitled event',
        allDay,
        startAt,
        endAt,
        url: httpsUrl(event.webLink),
      },
    ]
  })
}
