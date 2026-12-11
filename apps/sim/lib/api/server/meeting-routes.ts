import {
  extendInternalErrorPolicy,
  internalErrorResponse,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { MeetingConflictError, MeetingGoneError } from '@/lib/meetings/errors'
import type { Recording } from '@/lib/meetings/recording'
import type { getMeeting } from '@/lib/meetings/repository'

/** The recorder acts on these: 410 tells it to discard what it holds, and a 409 says why to stop. */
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

/**
 * A page open on a live meeting polls, so reads have a bucket apart from what people do. One tab on
 * a three-hour meeting makes about 35 a minute, so this is two tabs with room to spare.
 */
export const meetingReadRoutePolicy = {
  ...policy,
  rateLimit: internalRateLimits.user({
    bucketName: 'meetings-read',
    config: { maxTokens: 120, refillRate: 2, refillIntervalMs: 1_000 },
  }),
}

export const meetingRoutePolicy = {
  ...policy,
  rateLimit: internalRateLimits.user({ bucketName: 'meetings' }),
}

/** Uploads and heartbeats arrive every few seconds for hours, so the recorder has its own bucket. */
export const meetingRecorderRoutePolicy = {
  ...policy,
  rateLimit: internalRateLimits.user({
    bucketName: 'meetings-recorder',
    config: { maxTokens: 120, refillRate: 2, refillIntervalMs: 1_000 },
  }),
}

export function presentRecording(row: Recording) {
  return {
    meeting: {
      id: row.id,
      title: row.title,
      status: row.status,
      capture: row.capture,
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt?.toISOString() ?? null,
    },
  }
}

export function presentMeeting(row: Awaited<ReturnType<typeof getMeeting>>) {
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
      summary: row.gist !== null && row.body !== null ? { gist: row.gist, body: row.body } : null,
      transcriptUnavailable: row.transcriptUnavailable,
      recorder: row.isOwner ? { deviceId: row.recorderDeviceId, capture: row.capture } : null,
    },
  }
}
