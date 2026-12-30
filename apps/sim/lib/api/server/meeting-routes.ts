import {
  extendInternalErrorPolicy,
  internalErrorResponse,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import type { CalendarEvent, CalendarProvider } from '@/lib/meetings/calendar/source'
import {
  MeetingConflictError,
  MeetingGoneError,
  MeetingsOffError,
  MeetingUsageExceededError,
} from '@/lib/meetings/errors'
import type { Recording } from '@/lib/meetings/recording'
import type { getMeeting } from '@/lib/meetings/repository'
import type { SummaryFailure } from '@/lib/meetings/summary/store'

/**
 * To the recorder, a 401, 403, 404, 409 or 410 is final: it stops, and may delete speech that is
 * stored nowhere else. So each must be a verdict on this caller or this meeting. Anything that may
 * pass, such as a setting that could not be read, must be a 5xx, which it retries.
 */
const errorPolicy = extendInternalErrorPolicy(internalOrchestrationErrorPolicy, (error) => {
  if (error instanceof MeetingGoneError) return internalErrorResponse(410, { error: error.message })
  if (error instanceof MeetingConflictError) {
    return internalErrorResponse(409, {
      error: error.message,
      reason: error.reason,
      ...(error.activeMeeting
        ? {
            activeMeeting: {
              ...error.activeMeeting,
              startedAt: error.activeMeeting.startedAt.toISOString(),
            },
          }
        : {}),
    })
  }
  return null
})

const policy = {
  auth: internalSessionAuth,
  errorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
}

/** Two requests a second, with a minute's worth to spare. */
const BUSY_BUCKET = { maxTokens: 120, refillRate: 2, refillIntervalMs: 1_000 }

/**
 * A page open on a live meeting polls, so reads have a bucket apart from what people do. One tab on
 * a three-hour meeting makes about 35 a minute, so this is two tabs with room to spare.
 */
export const meetingReadRoutePolicy = {
  ...policy,
  rateLimit: internalRateLimits.user({
    bucketName: 'meetings-read',
    config: BUSY_BUCKET,
  }),
}

export const meetingRoutePolicy = {
  ...policy,
  rateLimit: internalRateLimits.user({ bucketName: 'meetings' }),
}

/** Uploads and heartbeats arrive every few seconds for hours, so the recorder has its own bucket. */
export const meetingStartRoutePolicy = {
  ...policy,
  rateLimit: internalRateLimits.user({
    bucketName: 'meetings-recorder',
    config: BUSY_BUCKET,
  }),
}

/**
 * For every request about a recording already started. Meeting notes being off, which an outage can
 * look like, is for it to wait out: the 404 everything else gets would say the meeting was deleted.
 */
export const meetingRecorderRoutePolicy = {
  ...meetingStartRoutePolicy,
  errorPolicy: extendInternalErrorPolicy(errorPolicy, (error) => {
    if (error instanceof MeetingsOffError)
      return internalErrorResponse(503, { error: 'Not available right now' })
    if (error instanceof MeetingUsageExceededError)
      return internalErrorResponse(402, { error: error.message })
    return null
  }),
}

/** The browser extension sends who Meet showed speaking every few seconds, apart from the recorder. */
export const meetSpeakersRoutePolicy = {
  ...meetingRecorderRoutePolicy,
  rateLimit: internalRateLimits.user({
    bucketName: 'meetings-meet-speakers',
    config: BUSY_BUCKET,
  }),
}

/** An event on one of the person's calendars. */
export function presentCalendarEvent({
  provider,
  calendarId,
  eventId,
  title,
  startsAt,
  endsAt,
}: CalendarEvent & { provider: CalendarProvider }) {
  return {
    provider,
    calendarId,
    eventId,
    title: title ?? null,
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
  }
}

export function presentRecording(row: Recording & { keyterms?: string[] }) {
  return {
    meeting: {
      id: row.id,
      title: row.title,
      status: row.status,
      capture: row.capture,
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt?.toISOString() ?? null,
      ...(row.keyterms && { keyterms: row.keyterms }),
    },
  }
}

/** Why the owner's summary failed, among the reasons the owner can have fixed. */
function summaryFailureOf({
  isOwner,
  status,
  statusReason,
}: Pick<Awaited<ReturnType<typeof getMeeting>>, 'isOwner' | 'status' | 'statusReason'>) {
  if (!isOwner || status !== 'failed') return null
  if (statusReason === ('usage_limit' satisfies SummaryFailure)) return 'out_of_usage' as const
  if (statusReason === ('model_unavailable' satisfies SummaryFailure))
    return 'model_unavailable' as const
  return null
}

export function presentMeeting(row: Awaited<ReturnType<typeof getMeeting>>) {
  const summaryFailure = summaryFailureOf(row)
  return {
    meeting: {
      id: row.id,
      title: row.title,
      status: row.status,
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt?.toISOString() ?? null,
      timeZone: row.timeZone,
      owner: { id: row.ownerUserId, name: row.ownerName },
      isOwner: row.isOwner,
      summary:
        row.gist !== null && row.body !== null
          ? { gist: row.gist, body: row.body, edited: row.editedByOwnerAt !== null }
          : null,
      summaryFailure,
      outOfUsage: summaryFailure === 'out_of_usage',
      importSource: row.importSource,
      notes: row.notes,
      calendarEvent: row.calendarEvent,
      attendees: row.attendees,
      speakers: row.speakers,
      transcriptUnavailable: row.transcriptUnavailable,
      transcriptFullAtMs: row.transcriptFullAtMs,
      transcriptRevision: row.transcriptRevision,
      callNotice: row.callNotice && {
        postedIn: row.callNotice.postedIn,
        postedAt: row.callNotice.postedAt.toISOString(),
      },
      recorder:
        row.isOwner && row.recorderDeviceId !== null
          ? { deviceId: row.recorderDeviceId, capture: row.capture }
          : null,
    },
  }
}
