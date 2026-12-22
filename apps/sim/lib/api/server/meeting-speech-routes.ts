import { meetingRecorderRoutePolicy } from '@/lib/api/server/meeting-routes'
import { extendInternalErrorPolicy, internalErrorResponse } from '@/lib/api/server/routes'
import { RateLimiter, type TokenBucketConfig } from '@/lib/core/rate-limiter'
import { SpeechTokenError } from '@/lib/speech/realtime'

/** One track: a dozen reconnects in a burst, then one a minute. */
const TRACK_RATE_LIMIT = {
  maxTokens: 12,
  refillRate: 1,
  refillIntervalMs: 60_000,
} as const
/**
 * One person, across all their meetings, so that moving to a new one buys nothing. A session lasts
 * up to two hours, so both tracks need a few an hour at most; this leaves room for a reconnect every
 * few minutes and a burst for a bad connection at the start.
 */
const PERSON_RATE_LIMIT = {
  maxTokens: 16,
  refillRate: 1,
  refillIntervalMs: 3 * 60_000,
} as const
const rateLimiter = new RateLimiter()

class SpeechSessionRateLimitError extends Error {
  constructor(readonly retryAfterMs: number) {
    super('Too many speech sessions for this meeting')
    this.name = 'SpeechSessionRateLimitError'
  }
}

async function spend(key: string, limit: TokenBucketConfig): Promise<void> {
  const { allowed, retryAfterMs } = await rateLimiter.checkRateLimitDirect(
    `meeting-speech:${key}`,
    limit
  )
  if (!allowed) throw new SpeechSessionRateLimitError(retryAfterMs ?? limit.refillIntervalMs)
}

/**
 * Each track of a meeting has its own bucket, checked first, so one that keeps reconnecting never
 * silences the other. Keyed by the person too, so nobody can spend another's by naming their
 * meeting.
 */
export async function enforceSpeechSessionRateLimit(session: {
  userId: string
  meetingId: string
  track: string
}): Promise<void> {
  await spend(`${session.userId}:${session.meetingId}:${session.track}`, TRACK_RATE_LIMIT)
  await spend(session.userId, PERSON_RATE_LIMIT)
}

const SPEECH_ERROR_STATUS = { usage_limit: 402, unconfigured: 503, provider_failed: 502 } as const

export const meetingSpeechRoutePolicy = {
  ...meetingRecorderRoutePolicy,
  errorPolicy: extendInternalErrorPolicy(meetingRecorderRoutePolicy.errorPolicy, (error) => {
    if (error instanceof SpeechSessionRateLimitError) {
      return internalErrorResponse(
        429,
        { error: error.message },
        { 'Retry-After': String(Math.ceil(error.retryAfterMs / 1_000)) }
      )
    }
    if (error instanceof SpeechTokenError)
      return internalErrorResponse(SPEECH_ERROR_STATUS[error.reason], { error: error.message })
    return null
  }),
}
