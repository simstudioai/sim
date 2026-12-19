import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts/types'

const webhooksRouteQuerySchema = z.object({
  workflowId: z.string().optional(),
  blockId: z.string().optional(),
})

const webhooksByBlockQuerySchema = z.object({
  workflowId: z.string().min(1),
  blockId: z.string().min(1),
})

const webhookProviderConfigSchema = z.record(z.string(), z.unknown())

const webhookDataSchema = z
  .object({
    id: z.string(),
    provider: z.string().nullable().optional(),
    /** Null for shared-app providers (native Slack, TikTok), which route by `routingKey`. */
    path: z.string().nullable().optional(),
    providerConfig: webhookProviderConfigSchema.nullable().optional(),
    isActive: z.boolean().optional(),
    /** Stored as written; read it through `readWebhookDisableReason`. */
    disabledReason: z.string().nullable().optional(),
    /** Null when confirmed or still retrying; read it through `parseSubscriptionActivationFailure`. */
    subscriptionActivationFailure: z.string().nullable().optional(),
  })
  .passthrough()

export type WebhookData = z.output<typeof webhookDataSchema>

const webhookListItemSchema = z.object({
  webhook: webhookDataSchema,
  workflow: z
    .object({
      id: z.string(),
      name: z.string(),
    })
    .optional(),
})

const webhookUpsertBodySchema = z
  .object({
    workflowId: z.string().optional(),
    path: z.string().optional(),
    provider: z.string().optional(),
    providerConfig: webhookProviderConfigSchema.optional(),
    blockId: z.string().optional(),
  })
  .strict()

const webhookIdParamsSchema = z.object({
  id: z.string().min(1),
})

/**
 * Pauses or resumes a webhook trigger. Re-enabling always clears the failure
 * count, so the count is not caller-settable; `failedCount: 0` is still
 * accepted and ignored so an editor loaded before that change keeps working.
 */
const webhookPatchBodySchema = z
  .object({
    isActive: z.boolean({ error: 'isActive must be a boolean' }),
    failedCount: z.literal(0).optional(),
  })
  .strict()

const webhookPollingParamsSchema = z.object({
  provider: z.string().min(1),
})

const webhookTriggerParamsSchema = z.object({
  path: z.string().min(1),
})

export const webhookSvixHeadersSchema = z.object({
  'svix-id': z.string().min(1),
  'svix-timestamp': z.string().min(1),
  'svix-signature': z.string().min(1),
})

export const agentMailEnvelopeSchema = z
  .object({
    event_type: z.string(),
    message: z.unknown().optional(),
  })
  .passthrough()

/**
 * Unverified view of an AgentMail envelope, read only to pick which secret to
 * check. An AgentMail inbox id is the inbox's email address, so the bound is
 * RFC 5321's maximum address length rather than an arbitrary cutoff.
 */
export const agentMailRoutingSchema = z.object({
  message: z.object({
    inbox_id: z
      .string()
      .min(1, 'message.inbox_id cannot be empty')
      .max(320, 'message.inbox_id exceeds the maximum email address length'),
  }),
})

const agentMailAttachmentSchema = z
  .object({
    attachment_id: z.string(),
    filename: z.string(),
    content_type: z.string(),
    size: z.number(),
    inline: z.boolean().optional(),
  })
  .passthrough()

/** Verdicts stay free-form so a result outside RFC 8601's vocabulary cannot fail the message. */
const agentMailAuthenticationResultsSchema = z
  .object({
    spf: z.string().optional(),
    dkim: z.string().optional(),
    dmarc: z.string().optional(),
    dkim_domain: z.string().optional(),
  })
  .passthrough()

export const agentMailMessageSchema = z
  .object({
    message_id: z.string(),
    thread_id: z.string(),
    inbox_id: z.string(),
    organization_id: z.string().optional(),
    from: z.string(),
    to: z.array(z.string()),
    cc: z.array(z.string()).optional(),
    bcc: z.array(z.string()).optional(),
    reply_to: z.array(z.string()).optional(),
    subject: z.string().optional(),
    preview: z.string().optional(),
    text: z.string().nullable().optional(),
    html: z.string().nullable().optional(),
    attachments: z.array(agentMailAttachmentSchema).optional(),
    in_reply_to: z.string().optional(),
    references: z.array(z.string()).optional(),
    labels: z.array(z.string()).optional(),
    authentication_results: agentMailAuthenticationResultsSchema.optional(),
    sort_key: z.string().optional(),
    updated_at: z.string().optional(),
    created_at: z.string(),
  })
  .passthrough()

const listWebhooksByBlockResponseSchema = z.object({
  webhooks: z.array(webhookListItemSchema),
})

export type ListWebhooksByBlockResponse = z.output<typeof listWebhooksByBlockResponseSchema>

const listWebhooksResponseSchema = z.object({
  webhooks: z.array(webhookListItemSchema),
})

const upsertWebhookResponseSchema = z.object({
  webhook: webhookDataSchema,
})

const getWebhookResponseSchema = z.object({
  webhook: webhookListItemSchema,
})

const updateWebhookResponseSchema = z.object({
  webhook: webhookDataSchema,
})

const deleteWebhookResponseSchema = z.object({
  success: z.literal(true),
})

const webhookPollingResponseSchema = z
  .object({
    success: z.boolean(),
    message: z.string(),
    requestId: z.string(),
    status: z.enum(['skip', 'completed']).optional(),
    total: z.number().optional(),
    successful: z.number().optional(),
    failed: z.number().optional(),
    error: z.string().optional(),
  })
  .passthrough()

export const listWebhooksByBlockContract = defineRouteContract({
  method: 'GET',
  path: '/api/webhooks',
  query: webhooksByBlockQuerySchema,
  response: {
    mode: 'json',
    schema: listWebhooksByBlockResponseSchema,
  },
})

export const listWebhooksContract = defineRouteContract({
  method: 'GET',
  path: '/api/webhooks',
  query: webhooksRouteQuerySchema,
  response: {
    mode: 'json',
    schema: listWebhooksResponseSchema,
  },
})

export const upsertWebhookContract = defineRouteContract({
  method: 'POST',
  path: '/api/webhooks',
  body: webhookUpsertBodySchema,
  response: {
    mode: 'json',
    schema: upsertWebhookResponseSchema,
  },
})

export const getWebhookContract = defineRouteContract({
  method: 'GET',
  path: '/api/webhooks/[id]',
  params: webhookIdParamsSchema,
  response: {
    mode: 'json',
    schema: getWebhookResponseSchema,
  },
})

export const updateWebhookContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/webhooks/[id]',
  params: webhookIdParamsSchema,
  body: webhookPatchBodySchema,
  response: {
    mode: 'json',
    schema: updateWebhookResponseSchema,
  },
})

export const deleteWebhookContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/webhooks/[id]',
  params: webhookIdParamsSchema,
  response: {
    mode: 'json',
    schema: deleteWebhookResponseSchema,
  },
})

export const webhookPollingContract = defineRouteContract({
  method: 'GET',
  path: '/api/webhooks/poll/[provider]',
  params: webhookPollingParamsSchema,
  response: {
    mode: 'json',
    schema: webhookPollingResponseSchema,
  },
})

/**
 * Webhook trigger endpoints proxy provider responses back to the caller. The
 * payload shape varies per provider (challenge text, queued execution result,
 * pre-deployment verification, etc.) so the response is genuinely unbounded
 * and stays as `z.unknown()`.
 */
export const webhookTriggerGetContract = defineRouteContract({
  method: 'GET',
  path: '/api/webhooks/trigger/[path]',
  params: webhookTriggerParamsSchema,
  response: {
    mode: 'json',
    // untyped-response: webhook trigger forwards arbitrary provider verification or workflow execution payloads
    schema: z.unknown(),
  },
})

export const webhookTriggerPostContract = defineRouteContract({
  method: 'POST',
  path: '/api/webhooks/trigger/[path]',
  params: webhookTriggerParamsSchema,
  response: {
    mode: 'json',
    // untyped-response: webhook trigger forwards arbitrary provider challenge or workflow execution payloads
    schema: z.unknown(),
  },
})

/**
 * `PUT`, `PATCH` and `DELETE` deliveries. Same shape as the `POST` contract — they exist as
 * separate declarations rather than reusing it so each route method is described by a contract
 * that states its own method, which is what the boundary audit and any future client read.
 */
export const webhookTriggerPutContract = defineRouteContract({
  method: 'PUT',
  path: '/api/webhooks/trigger/[path]',
  params: webhookTriggerParamsSchema,
  response: {
    mode: 'json',
    // untyped-response: webhook trigger forwards arbitrary provider challenge or workflow execution payloads
    schema: z.unknown(),
  },
})

export const webhookTriggerPatchContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/webhooks/trigger/[path]',
  params: webhookTriggerParamsSchema,
  response: {
    mode: 'json',
    // untyped-response: webhook trigger forwards arbitrary provider challenge or workflow execution payloads
    schema: z.unknown(),
  },
})

export const webhookTriggerDeleteContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/webhooks/trigger/[path]',
  params: webhookTriggerParamsSchema,
  response: {
    mode: 'json',
    // untyped-response: webhook trigger forwards arbitrary provider challenge or workflow execution payloads
    schema: z.unknown(),
  },
})

/**
 * TikTok app-level webhook ingress. Signature is verified from the raw body
 * before this schema runs; `content` remains a JSON string per TikTok docs.
 */
export const tiktokWebhookEnvelopeSchema = z.object({
  client_key: z.string().min(1).max(255),
  event: z.string().min(1).max(255),
  create_time: z.number().int().nonnegative(),
  user_openid: z.string().min(1).max(255),
  content: z.string().max(1_000_000),
})

const tiktokWebhookHeadersSchema = z.object({
  'tiktok-signature': z.string().min(1),
})

const tiktokWebhookResponseSchema = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({ error: z.string().min(1) }),
])

export const tiktokWebhookContract = defineRouteContract({
  method: 'POST',
  path: '/api/webhooks/tiktok',
  headers: tiktokWebhookHeadersSchema,
  // Body is validated after HMAC verification against the raw payload.
  body: tiktokWebhookEnvelopeSchema,
  response: {
    mode: 'json',
    schema: tiktokWebhookResponseSchema,
  },
})

/** Intuit's app-level QuickBooks CloudEvent envelope. */
export const quickBooksWebhookEventSchema = z.object({
  specversion: z.string().min(1).max(32),
  id: z.string().min(1).max(255),
  source: z.string().min(1).max(2048),
  type: z.string().min(1).max(255),
  datacontenttype: z.string().min(1).max(255).optional(),
  time: z.string().datetime({ offset: true }),
  intuitentityid: z.string().min(1).max(255),
  intuitaccountid: z.string().min(1).max(255),
  data: z.unknown().optional(),
})

/** Maximum CloudEvents Intuit batches into a single webhook delivery. */
export const QUICKBOOKS_WEBHOOK_MAX_EVENTS = 1000

const quickBooksWebhookEventsSchema = z
  .array(quickBooksWebhookEventSchema)
  .min(1)
  .max(QUICKBOOKS_WEBHOOK_MAX_EVENTS)

export type QuickBooksWebhookEvent = z.input<typeof quickBooksWebhookEventSchema>

export const quickBooksWebhookParamsSchema = z.object({
  appKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid QuickBooks webhook app key'),
})

export const quickBooksWebhookContract = defineRouteContract({
  method: 'POST',
  path: '/api/webhooks/quickbooks/[appKey]',
  params: quickBooksWebhookParamsSchema,
  headers: z.object({ 'intuit-signature': z.string().min(1) }),
  // Body is validated after HMAC verification against the raw payload.
  body: quickBooksWebhookEventsSchema,
  response: {
    mode: 'json',
    schema: z.union([z.object({ ok: z.literal(true) }), z.object({ error: z.string().min(1) })]),
  },
})
