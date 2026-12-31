import type { UsageLimitScope } from '@/lib/billing/core/attribution'
/** Why a speech-to-text session could not be had; the routes map `reason` to a status. */
export class SpeechTokenError extends Error {
  constructor(
    readonly reason: 'usage_limit' | 'unconfigured' | 'provider_failed',
    message: string,
    readonly scope?: UsageLimitScope
  ) {
    super(message)
    this.name = 'SpeechTokenError'
  }
}
