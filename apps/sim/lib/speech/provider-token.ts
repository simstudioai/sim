import { createLogger } from '@sim/logger'
import { z } from 'zod'
import { env } from '@/lib/core/config/env'

const logger = createLogger('SpeechToken')
const ELEVENLABS_TOKEN_URL = 'https://api.elevenlabs.io/v1/single-use-token/realtime_scribe'
const providerTokenSchema = z.object({ token: z.string().min(1) })
const providerErrorSchema = z.object({
  detail: z.string().optional(),
  message: z.string().optional(),
})

export class SpeechTokenError extends Error {
  constructor(
    readonly reason: 'usage_limit' | 'unconfigured' | 'provider_failed',
    message: string,
    readonly scope?: 'actor' | 'payer' | 'member'
  ) {
    super(message)
    this.name = 'SpeechTokenError'
  }
}

/**
 * Asks ElevenLabs for a token that opens one realtime transcription session, of at most
 * `maxSessionSeconds` when given. The caller chooses the `fetch`, which decides the egress route.
 */
export async function requestProviderToken(options: {
  fetch: typeof fetch
  maxSessionSeconds?: number
}): Promise<string> {
  const apiKey = env.ELEVENLABS_API_KEY
  if (!apiKey?.trim()) {
    throw new SpeechTokenError('unconfigured', 'Speech-to-text service is not configured')
  }

  const url =
    options.maxSessionSeconds === undefined
      ? ELEVENLABS_TOKEN_URL
      : `${ELEVENLABS_TOKEN_URL}?max_session_duration_seconds=${options.maxSessionSeconds}`
  const response = await options.fetch(url, {
    method: 'POST',
    headers: { 'xi-api-key': apiKey },
  })
  if (!response.ok) {
    const error = providerErrorSchema.safeParse(await response.json().catch(() => ({})))
    const message =
      (error.success && (error.data.detail || error.data.message)) ||
      `Token request failed (${response.status})`
    logger.error('ElevenLabs token request failed', { status: response.status, message })
    throw new SpeechTokenError('provider_failed', message)
  }

  const { token } = providerTokenSchema.parse(await response.json())
  return token
}
