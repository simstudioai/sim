import { createLogger } from '@sim/logger'
import { safeCompare } from '@sim/security/compare'
import { toRecord } from '@sim/utils/object'
import { NextResponse } from 'next/server'
import type {
  AuthContext,
  EventMatchContext,
  FormatInputContext,
  FormatInputResult,
  WebhookProviderHandler,
} from '@/lib/webhooks/providers/types'
import { buildFallbackDeliveryFingerprint } from '@/lib/webhooks/providers/utils'

const logger = createLogger('WebhookProvider:Jamf')

export const jamfHandler: WebhookProviderHandler = {
  /**
   * Jamf Pro's Header Authentication sends the headers an admin typed. Its Hash Signature
   * option is not used: Jamf does not document the header or the signed bytes. Both the saved
   * and the sent secret are trimmed, so stray spaces typed on either side still match.
   */
  verifyAuth({ request, requestId, providerConfig }: AuthContext): NextResponse | null {
    const secret =
      typeof providerConfig.webhookSecret === 'string' ? providerConfig.webhookSecret.trim() : ''
    if (!secret) {
      logger.warn('Jamf webhook has no secret configured', { requestId })
      return new NextResponse('Unauthorized - Webhook secret not configured', { status: 401 })
    }
    const bearer = request.headers.get('authorization')?.match(/^bearer\s+(.*)$/is)?.[1]
    const presented = [request.headers.get('x-sim-webhook-secret'), bearer]
      .map((value) => value?.trim())
      .filter((value): value is string => Boolean(value))
    if (!presented.some((value) => safeCompare(value, secret))) {
      logger.warn('Jamf webhook secret verification failed', { requestId })
      return new NextResponse('Unauthorized - Invalid webhook secret', { status: 401 })
    }
    return null
  },

  async matchEvent({ body, providerConfig }: EventMatchContext) {
    const { isJamfEventMatch } = await import('@/triggers/jamf/utils')
    return isJamfEventMatch(String(providerConfig.triggerId ?? 'jamf_webhook'), body)
  },

  async formatInput({ body, webhook }: FormatInputContext): Promise<FormatInputResult> {
    const { buildJamfInput } = await import('@/triggers/jamf/utils')
    const { triggerId } = toRecord(webhook.providerConfig)
    return { input: buildJamfInput(String(triggerId ?? 'jamf_webhook'), body) }
  },

  /** Jamf sends no delivery ID, so a redelivery is recognized by its whole content. */
  extractIdempotencyId(body: unknown) {
    const { id, eventTimestamp } = toRecord(toRecord(body).webhook)
    if (id === undefined || eventTimestamp === undefined) return null
    return `jamf:${id}:${eventTimestamp}:${buildFallbackDeliveryFingerprint(body)}`
  },
}
