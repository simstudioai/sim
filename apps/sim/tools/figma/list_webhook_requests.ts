import { toStringOrNull } from '@sim/utils/coerce'
import { omit, toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FigmaListWebhookRequestsResponse, FigmaWebhookIdParams } from '@/tools/figma/types'
import { FIGMA_AUTH_PARAMS, FIGMA_OAUTH, FIGMA_READ, figmaUrl } from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** The event body without its `passcode`, the webhook secret Figma puts in every payload. */
function withoutPasscode(value: unknown) {
  const payload = toRecordOrNull(value)
  return payload ? omit(payload, ['passcode']) : null
}

function mapWebhookRequest(value: unknown) {
  const request = toRecord(value)
  const sent = toRecordOrNull(request.request_info)
  const reply = toRecordOrNull(request.response_info)
  return {
    webhookId: toStringOrNull(request.webhook_id),
    requestInfo: sent
      ? {
          id: toStringOrNull(sent.id),
          endpoint: toStringOrNull(sent.endpoint),
          payload: withoutPasscode(sent.payload),
          sentAt: toStringOrNull(sent.sent_at),
        }
      : null,
    responseInfo: reply
      ? { status: toStringOrNull(reply.status), receivedAt: toStringOrNull(reply.received_at) }
      : null,
    errorMsg: toStringOrNull(request.error_msg),
  }
}

export const figmaListWebhookRequestsTool: ToolConfig<
  FigmaWebhookIdParams,
  FigmaListWebhookRequestsResponse
> = {
  id: 'figma_list_webhook_requests',
  name: 'Figma List Webhook Requests',
  description:
    'List the events a Figma webhook sent in the last week, with what your endpoint replied. Useful for debugging deliveries.',
  version: '1.0.0',
  effect: 'read',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: {
    ...FIGMA_AUTH_PARAMS,
    webhookId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Webhook ID',
    },
  },
  request: {
    ...FIGMA_READ,
    url: (params) =>
      figmaUrl(`/v2/webhooks/${safeUrlPathSegment(params.webhookId, 'webhookId')}/requests`),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { requests: toArray(data.requests).map(mapWebhookRequest) },
    }
  },
  outputs: {
    requests: {
      type: 'array',
      description: 'Requests sent in the last week',
      items: {
        type: 'object',
        properties: {
          webhookId: { type: 'string', description: 'Webhook the request was sent for' },
          requestInfo: {
            type: 'object',
            description: 'The request Figma sent',
            properties: {
              id: { type: 'string', description: 'ID of the webhook' },
              endpoint: { type: 'string', description: 'URL the request was sent to' },
              payload: { type: 'json', description: 'Body that was sent' },
              sentAt: { type: 'string', description: 'When it was sent (ISO 8601)' },
            },
          },
          responseInfo: {
            type: 'object',
            description: 'What your endpoint replied; null when it did not reply',
            nullable: true,
            properties: {
              status: { type: 'string', description: 'HTTP status code of the reply' },
              receivedAt: { type: 'string', description: 'When the reply arrived (ISO 8601)' },
            },
          },
          errorMsg: {
            type: 'string',
            description: 'Error for the request; null when there was none',
            nullable: true,
          },
        },
      },
    },
  },
}
