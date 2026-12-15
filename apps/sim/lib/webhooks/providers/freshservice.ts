import { createLogger } from '@sim/logger'
import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { NextResponse } from 'next/server'
import type {
  AuthContext,
  FormatInputContext,
  FormatInputResult,
  WebhookProviderHandler,
} from '@/lib/webhooks/providers/types'
import { verifyTokenAuth } from '@/lib/webhooks/providers/utils'
import { parseFreshserviceId } from '@/tools/freshservice/utils'

const logger = createLogger('WebhookProvider:Freshservice')

/**
 * Freshservice does not sign its webhooks, so the workflow that calls Sim carries a secret the
 * user chose. The Web Request node's documented API key authentication sends it as the whole
 * `Authorization` header; a `Bearer` value or the `X-Sim-Webhook-Secret` header also works.
 */
export const freshserviceHandler: WebhookProviderHandler = {
  deliveryIdOptional: true,

  verifyAuth({ request, requestId, providerConfig }: AuthContext): NextResponse | null {
    const secret = toStringOrNull(providerConfig.webhookSecret)?.trim()
    if (!secret) {
      logger.warn('Freshservice webhook has no secret configured', { requestId })
      return new NextResponse('Unauthorized - Webhook secret not configured', { status: 401 })
    }
    const authorized =
      verifyTokenAuth(request, secret, 'authorization') ||
      verifyTokenAuth(request, secret) ||
      verifyTokenAuth(request, secret, 'x-sim-webhook-secret')
    if (!authorized) {
      logger.warn('Freshservice webhook secret did not match', { requestId })
      return new NextResponse('Unauthorized - Invalid webhook secret', { status: 401 })
    }
    return null
  },

  async formatInput({ body }: FormatInputContext): Promise<FormatInputResult> {
    const payload = toRecord(body)
    const id = payload.id
    return {
      input: {
        event: toStringOrNull(payload.event),
        module: toStringOrNull(payload.module),
        recordId: parseFreshserviceId(id),
        displayId: typeof id === 'number' ? String(id) : toStringOrNull(id),
        payload,
      },
    }
  },
}
