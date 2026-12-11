import { meetingRecorderRoutePolicy } from '@/lib/api/server/meeting-routes'
import { extendInternalErrorPolicy, internalErrorResponse } from '@/lib/api/server/routes'
import { RateLimiter } from '@/lib/core/rate-limiter'
import { SpeechTokenError } from '@/lib/speech/provider-token'

/** A dozen reconnects in a burst, then one a minute: far more than a three-hour track needs. */
const SPEECH_SESSION_RATE_LIMIT = {
  maxTokens: 12,
  refillRate: 1,
  refillIntervalMs: 60_000,
} as const
const rateLimiter = new RateLimiter()

class SpeechSessionRateLimitError extends Error {
  constructor(readonly retryAfterMs: number) {
    super('Too many speech sessions for this meeting')
    this.name = 'SpeechSessionRateLimitError'
  }
}

/**
 * Each track of a meeting has its own bucket, so one that keeps reconnecting never silences the
 * other. Keyed by the person too, so nobody can spend another's by naming their meeting.
 */
export async function enforceSpeechSessionRateLimit(session: {
  userId: string
  meetingId: string
  track: string
}): Promise<void> {
  const { allowed, retryAfterMs } = await rateLimiter.checkRateLimitDirect(
    `meeting-speech:${session.userId}:${session.meetingId}:${session.track}`,
    SPEECH_SESSION_RATE_LIMIT
  )
  if (!allowed)
    throw new SpeechSessionRateLimitError(
      retryAfterMs ?? SPEECH_SESSION_RATE_LIMIT.refillIntervalMs
    )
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
