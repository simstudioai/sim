import { z } from 'zod'
import { noInputSchema, nonEmptyIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { v2OrganizationParamsSchema } from '@/lib/api/contracts/v2/organizations'
import {
  v2CursorListResponse,
  v2DataResponse,
  v2PaginationFields,
  v2SortFields,
  v2TimestampSchema,
} from '@/lib/api/contracts/v2/shared'
import { ORGANIZATION_WEBHOOK_EVENT_TYPES } from '@/lib/organization-webhooks/events'

const v2OrganizationWebhookParamsSchema = v2OrganizationParamsSchema
  .extend({
    webhookId: nonEmptyIdSchema.max(255).describe('Webhook endpoint identifier.'),
  })
  .strict()
const v2OrganizationWebhookDeliveryParamsSchema = v2OrganizationWebhookParamsSchema
  .extend({
    deliveryId: nonEmptyIdSchema.max(255).describe('Delivery identifier.'),
  })
  .strict()

const eventTypeSchema = z.enum(ORGANIZATION_WEBHOOK_EVENT_TYPES)

const webhookUrlSchema = z
  .string()
  .trim()
  .max(2048, 'url cannot exceed 2048 characters')
  .url('url must be a valid URL')
  .refine(
    (url) => {
      const parsed = URL.parse(url)
      return !parsed?.username && !parsed?.password
    },
    {
      message: 'url cannot contain credentials; authenticate requests by their signature',
    }
  )
  .describe(
    'URL that receives the events. On the hosted service it must use HTTPS and resolve to a public address; a self-hosted deployment also allows plain HTTP and private addresses for hosts its operator allowlists. It is checked again before every delivery, and redirects are not followed.'
  )
const webhookDescriptionSchema = z
  .string()
  .trim()
  .max(500, 'description cannot exceed 500 characters')
const webhookEventTypesSchema = z
  .array(eventTypeSchema)
  .min(1, 'eventTypes must name at least one event type')
  .max(ORGANIZATION_WEBHOOK_EVENT_TYPES.length)
  .refine((types) => new Set(types).size === types.length, {
    message: 'eventTypes cannot name an event type twice',
  })
  .describe('Event types the endpoint receives.')

const v2OrganizationWebhookSchema = z
  .object({
    id: z.string().describe('Webhook endpoint identifier.'),
    url: z.string().describe('URL that receives the events.'),
    description: z.string().nullable().describe('Your description of the endpoint, or null.'),
    eventTypes: z.array(eventTypeSchema).describe('Event types the endpoint receives.'),
    enabled: z.boolean().describe('Whether events are delivered to the endpoint.'),
    disabledReason: z
      .enum(['manual', 'failing'])
      .nullable()
      .describe(
        '`manual` when it was turned off through the API, `failing` when Sim turned it off after 72 hours of failed deliveries, or null while enabled.'
      ),
    disabledAt: v2TimestampSchema.nullable().describe('When the endpoint was turned off.'),
    failingSince: v2TimestampSchema
      .nullable()
      .describe(
        'When the current run of failed delivery attempts began, or null when the last attempt succeeded.'
      ),
    lastSuccessAt: v2TimestampSchema
      .nullable()
      .describe('When a delivery to the endpoint last succeeded.'),
    secretRotatedAt: v2TimestampSchema
      .nullable()
      .describe('When the signing secret was last rotated.'),
    previousSecretExpiresAt: v2TimestampSchema
      .nullable()
      .describe(
        'Until when deliveries are also signed with the previous secret, or null when only the current secret signs.'
      ),
    createdAt: v2TimestampSchema.describe('When the endpoint was registered.'),
    updatedAt: v2TimestampSchema.describe('When the endpoint was last changed.'),
  })
  .meta({
    id: 'V2OrganizationWebhook',
    title: 'Organization webhook endpoint',
    description: 'An endpoint that receives signed events about the organization.',
  })

const v2OrganizationWebhookWithSecretSchema = v2OrganizationWebhookSchema
  .extend({
    secret: z
      .string()
      .describe(
        'Signing secret. Returned only here; store it to verify the `X-Sim-Signature` header.'
      ),
  })
  .meta({
    id: 'V2OrganizationWebhookWithSecret',
    title: 'Organization webhook endpoint with secret',
    description: 'An endpoint and its signing secret, returned once.',
  })

const deliveryStatusSchema = z.enum(['pending', 'succeeded', 'failed', 'cancelled'])

const v2OrganizationWebhookDeliverySchema = z
  .object({
    id: z.string().describe('Delivery identifier, sent as the `X-Sim-Delivery-Id` header.'),
    eventId: z
      .string()
      .describe(
        'Event identifier, sent as the `X-Sim-Event-Id` and `Idempotency-Key` headers and the payload `id`. The same across retries and redeliveries.'
      ),
    eventType: eventTypeSchema.describe('Event type.'),
    status: deliveryStatusSchema.describe(
      '`pending` while attempts continue, `succeeded` after a 2xx response, `failed` when 24 hours passed without one, or `cancelled` when the endpoint was turned off or the delivery could not continue.'
    ),
    attempts: z.number().int().describe('Attempts made so far.'),
    nextAttemptAt: v2TimestampSchema
      .nullable()
      .describe(
        'While pending, the earliest time of its next attempt; it is also sent only after every older pending delivery to the endpoint.'
      ),
    expiresAt: v2TimestampSchema.describe('When attempts stop, 24 hours after the delivery began.'),
    lastAttemptAt: v2TimestampSchema.nullable().describe('When the last attempt was made.'),
    lastResponseStatus: z
      .number()
      .int()
      .nullable()
      .describe('HTTP status of the last attempt, or null when no response arrived.'),
    lastError: z
      .string()
      .nullable()
      .describe('Why the last attempt failed. Response bodies are never stored.'),
    completedAt: v2TimestampSchema.nullable().describe('When the delivery stopped being pending.'),
    redeliveryOfId: z
      .string()
      .nullable()
      .describe('The delivery this one redelivers, or null for the original delivery.'),
    createdAt: v2TimestampSchema.describe('When the delivery began.'),
  })
  .meta({
    id: 'V2OrganizationWebhookDelivery',
    title: 'Organization webhook delivery',
    description: 'One event sent to one endpoint, with its attempts.',
  })

const v2CreateOrganizationWebhookBodySchema = z
  .object({
    url: webhookUrlSchema,
    eventTypes: webhookEventTypesSchema,
    description: webhookDescriptionSchema.optional().describe('Your description of the endpoint.'),
  })
  .strict()

const v2UpdateOrganizationWebhookBodySchema = z
  .object({
    url: webhookUrlSchema.optional(),
    eventTypes: webhookEventTypesSchema.optional(),
    description: webhookDescriptionSchema
      .nullable()
      .optional()
      .describe('Your description of the endpoint; null clears it.'),
    enabled: z
      .boolean()
      .optional()
      .describe(
        'False turns the endpoint off and cancels its pending deliveries. True turns it back on and clears its failure state.'
      ),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'Provide at least one of url, eventTypes, description or enabled',
  })

const v2RotateOrganizationWebhookSecretBodySchema = z
  .object({
    expirePreviousNow: z
      .boolean()
      .optional()
      .describe(
        'Stop signing with the current secret immediately. By default it keeps signing alongside the new one for 24 hours.'
      ),
  })
  .strict()

const v2ListOrganizationWebhookDeliveriesQuerySchema = z
  .object({
    status: deliveryStatusSchema.optional().describe('Only deliveries with this status.'),
    ...v2SortFields(['createdAt'] as const, { sortBy: 'createdAt', sortOrder: 'desc' }),
    ...v2PaginationFields({ description: 'Maximum deliveries to return per page.' }),
  })
  .strict()

export const v2ListOrganizationWebhooksContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/webhooks',
  params: v2OrganizationParamsSchema,
  query: noInputSchema,
  response: {
    mode: 'json',
    schema: v2CursorListResponse(v2OrganizationWebhookSchema, { paged: false }),
  },
})
export const v2CreateOrganizationWebhookContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/organizations/[organizationId]/webhooks',
  params: v2OrganizationParamsSchema,
  query: noInputSchema,
  body: v2CreateOrganizationWebhookBodySchema,
  response: {
    mode: 'json',
    status: 201,
    schema: v2DataResponse(v2OrganizationWebhookWithSecretSchema),
  },
})
export const v2GetOrganizationWebhookContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/webhooks/[webhookId]',
  params: v2OrganizationWebhookParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(v2OrganizationWebhookSchema) },
})
export const v2UpdateOrganizationWebhookContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/v2/organizations/[organizationId]/webhooks/[webhookId]',
  params: v2OrganizationWebhookParamsSchema,
  query: noInputSchema,
  body: v2UpdateOrganizationWebhookBodySchema,
  response: { mode: 'json', schema: v2DataResponse(v2OrganizationWebhookSchema) },
})
export const v2DeleteOrganizationWebhookContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/v2/organizations/[organizationId]/webhooks/[webhookId]',
  params: v2OrganizationWebhookParamsSchema,
  query: noInputSchema,
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z.object({
        id: nonEmptyIdSchema.describe('Deleted webhook endpoint identifier.'),
        deleted: z
          .literal(true)
          .describe('The endpoint and its delivery history were permanently deleted.'),
      })
    ),
  },
})
export const v2RotateOrganizationWebhookSecretContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/organizations/[organizationId]/webhooks/[webhookId]/rotate-secret',
  params: v2OrganizationWebhookParamsSchema,
  query: noInputSchema,
  body: v2RotateOrganizationWebhookSecretBodySchema.optional().default({}),
  response: { mode: 'json', schema: v2DataResponse(v2OrganizationWebhookWithSecretSchema) },
})
export const v2ListOrganizationWebhookDeliveriesContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/webhooks/[webhookId]/deliveries',
  params: v2OrganizationWebhookParamsSchema,
  query: v2ListOrganizationWebhookDeliveriesQuerySchema,
  response: { mode: 'json', schema: v2CursorListResponse(v2OrganizationWebhookDeliverySchema) },
})
export const v2RedeliverOrganizationWebhookContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/organizations/[organizationId]/webhooks/[webhookId]/deliveries/[deliveryId]/redeliver',
  params: v2OrganizationWebhookDeliveryParamsSchema,
  query: noInputSchema,
  body: noInputSchema.optional().default({}),
  response: {
    mode: 'json',
    status: 201,
    schema: v2DataResponse(v2OrganizationWebhookDeliverySchema),
  },
})

export type V2OrganizationWebhook = z.output<typeof v2OrganizationWebhookSchema>
export type V2OrganizationWebhookWithSecret = z.output<typeof v2OrganizationWebhookWithSecretSchema>
export type V2OrganizationWebhookDelivery = z.output<typeof v2OrganizationWebhookDeliverySchema>
export type V2CreateOrganizationWebhookBody = z.output<typeof v2CreateOrganizationWebhookBodySchema>
export type V2UpdateOrganizationWebhookBody = z.output<typeof v2UpdateOrganizationWebhookBodySchema>
