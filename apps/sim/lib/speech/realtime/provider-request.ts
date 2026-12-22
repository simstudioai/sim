import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { z } from 'zod'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { OutboundRoutingError } from '@/lib/core/network/routing'
import { SpeechTokenError } from '@/lib/speech/realtime/errors'
import type { RealtimeSpeechProvider } from '@/lib/speech/realtime/types'

const logger = createLogger('SpeechProviderRequest')

/**
 * Asks a provider for what opens one session, on the egress route of the organization whose
 * operation is running. Every failure but the organization's own routing
 * refusing the request becomes a `provider_failed` {@link SpeechTokenError}; the provider's answer
 * is never logged, since it may carry a credential.
 */
export async function requestSpeechCredential<T>(options: {
  provider: RealtimeSpeechProvider
  url: string
  init: RequestInit
  schema: z.ZodType<T>
}): Promise<T> {
  const { provider } = options
  const response = await outboundFetch(options.url, options.init).catch((error: unknown) => {
    if (error instanceof OutboundRoutingError) throw error
    logger.error('Speech-to-text provider could not be reached', {
      provider,
      error: getErrorMessage(error),
    })
    throw new SpeechTokenError('provider_failed', 'Speech-to-text service could not be reached')
  })
  if (!response.ok) {
    // The provider's words stay out of the log and the error: they may echo what the request carried.
    logger.error('Speech-to-text token request failed', { provider, status: response.status })
    throw new SpeechTokenError('provider_failed', 'Speech-to-text service refused the request')
  }
  const answer = options.schema.safeParse(await response.json().catch(() => null))
  if (!answer.success) {
    logger.error('Speech-to-text provider answered without a credential', { provider })
    throw new SpeechTokenError('provider_failed', 'Speech-to-text service gave no token')
  }
  return answer.data
}
