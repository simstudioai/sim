import { z } from 'zod'
import {
  continueOutboxHandler,
  deferOutboxHandler,
  type OutboxHandlerRegistry,
} from '@/lib/core/outbox/service'
import { fanOutOrganizationWebhookEvent } from '@/lib/organization-webhooks/deliveries'
import { sendOrganizationWebhookDisabledNotice } from '@/lib/organization-webhooks/disabled-notice'
import { drainOrganizationWebhookEndpoint } from '@/lib/organization-webhooks/drain'
import {
  ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT,
  ORGANIZATION_WEBHOOK_DRAIN_EVENT,
  ORGANIZATION_WEBHOOK_FANOUT_EVENT,
} from '@/lib/organization-webhooks/events'

const fanOutPayloadSchema = z.object({ eventId: z.string().min(1) })
const drainPayloadSchema = z.object({ endpointId: z.string().min(1) })
const disabledNoticePayloadSchema = z.object({
  endpointId: z.string().min(1),
  disabledAt: z.string().min(1),
  afterMemberId: z.string().min(1).optional(),
})

/**
 * Fan-out, each endpoint's drain, and the disabled notice. The delivery rows own every retry:
 * the drain's outbox row only says when to look at the endpoint again, so its waits spend no
 * outbox attempt, and only consecutive unexpected errors can dead-letter it.
 */
export const organizationWebhookOutboxHandlers = {
  [ORGANIZATION_WEBHOOK_FANOUT_EVENT]: async (rawPayload) => {
    const { eventId } = fanOutPayloadSchema.parse(rawPayload)
    await fanOutOrganizationWebhookEvent(eventId)
  },
  [ORGANIZATION_WEBHOOK_DRAIN_EVENT]: async (rawPayload, context) => {
    const { endpointId } = drainPayloadSchema.parse(rawPayload)
    const outcome = await drainOrganizationWebhookEndpoint(
      endpointId,
      context.signal,
      context.eventId
    )
    // A run that returns ran cleanly, so the row's attempt budget counts consecutive errors
    // rather than every error over the life of a long-lived drain.
    if (outcome.kind === 'continue') {
      return {
        ...continueOutboxHandler('Continue draining an organization webhook endpoint'),
        resetAttempts: true,
      }
    }
    if (outcome.kind === 'wait') {
      return { ...deferOutboxHandler(outcome.reason, outcome.ms, false), resetAttempts: true }
    }
  },
  [ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT]: async (rawPayload, context) => {
    return sendOrganizationWebhookDisabledNotice(
      disabledNoticePayloadSchema.parse(rawPayload),
      context
    )
  },
} satisfies OutboxHandlerRegistry
