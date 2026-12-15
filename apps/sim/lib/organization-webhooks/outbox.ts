import { z } from 'zod'
import { deferOutboxHandler, type OutboxHandlerRegistry } from '@/lib/core/outbox/service'
import {
  attemptOrganizationWebhookDelivery,
  fanOutOrganizationWebhookEvent,
} from '@/lib/organization-webhooks/deliveries'
import { sendOrganizationWebhookDisabledNotice } from '@/lib/organization-webhooks/disabled-notice'
import {
  ORGANIZATION_WEBHOOK_DELIVER_EVENT,
  ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT,
  ORGANIZATION_WEBHOOK_FANOUT_EVENT,
} from '@/lib/organization-webhooks/events'

const fanOutPayloadSchema = z.object({ eventId: z.string().min(1) })
const deliverPayloadSchema = z.object({ deliveryId: z.string().min(1) })
const disabledNoticePayloadSchema = z.object({
  endpointId: z.string().min(1),
  disabledAt: z.string().min(1),
})

/**
 * Fan-out, delivery and the disabled notice. A delivery makes one HTTP attempt per run and defers
 * itself with backoff, so the delivery row, not the outbox row, owns attempts and outcome.
 */
export const organizationWebhookOutboxHandlers = {
  [ORGANIZATION_WEBHOOK_FANOUT_EVENT]: async (rawPayload) => {
    const { eventId } = fanOutPayloadSchema.parse(rawPayload)
    await fanOutOrganizationWebhookEvent(eventId)
  },
  [ORGANIZATION_WEBHOOK_DELIVER_EVENT]: async (rawPayload, context) => {
    const { deliveryId } = deliverPayloadSchema.parse(rawPayload)
    const retryInMs = await attemptOrganizationWebhookDelivery(deliveryId, context.signal)
    if (retryInMs !== null) {
      return deferOutboxHandler('Organization webhook delivery failed; retrying', retryInMs)
    }
  },
  [ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT]: async (rawPayload, context) => {
    const { endpointId, disabledAt } = disabledNoticePayloadSchema.parse(rawPayload)
    await sendOrganizationWebhookDisabledNotice(endpointId, disabledAt, context.signal)
  },
} satisfies OutboxHandlerRegistry
