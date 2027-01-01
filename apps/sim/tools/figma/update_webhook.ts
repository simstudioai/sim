import { ErrorExtractorId } from '@/tools/error-extractors'
import { FIGMA_WEBHOOK_OUTPUT, mapFigmaWebhook } from '@/tools/figma/outputs'
import type { FigmaUpdateWebhookParams, FigmaWebhookResponse } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_OAUTH,
  FIGMA_WRITE,
  figmaUrl,
  figmaWebhookEvent,
  figmaWebhookStatus,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** Only the fields given are changed. */
function webhookChanges(params: FigmaUpdateWebhookParams) {
  const eventType = figmaWebhookEvent(params.eventType)
  const status = figmaWebhookStatus(params.status)
  const endpoint = params.endpoint?.trim()
  const description = params.description?.trim()
  const changes = {
    ...(eventType ? { event_type: eventType } : {}),
    ...(endpoint ? { endpoint } : {}),
    ...(params.passcode ? { passcode: params.passcode } : {}),
    ...(status ? { status } : {}),
    ...(description ? { description } : {}),
  }
  if (Object.keys(changes).length === 0) {
    throw new Error('Give at least one of eventType, endpoint, passcode, status or description')
  }
  return changes
}

export const figmaUpdateWebhookTool: ToolConfig<FigmaUpdateWebhookParams, FigmaWebhookResponse> = {
  id: 'figma_update_webhook',
  name: 'Figma Update Webhook',
  description:
    'Change the event, endpoint, passcode, status or description of a Figma webhook. Set status to PAUSED to stop events or ACTIVE to resume them.',
  version: '1.0.0',
  effect: 'write',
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
    eventType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'New event: FILE_UPDATE, FILE_VERSION_UPDATE, FILE_DELETE, LIBRARY_PUBLISH, FILE_COMMENT or DEV_MODE_STATUS_UPDATE',
    },
    endpoint: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New URL that receives the events, up to 2048 characters',
    },
    passcode: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description: 'New passcode Figma sends back with every event, up to 100 characters',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ACTIVE or PAUSED',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New name or description, up to 140 characters',
    },
  },
  request: {
    ...FIGMA_WRITE,
    url: (params) => figmaUrl(`/v2/webhooks/${safeUrlPathSegment(params.webhookId, 'webhookId')}`),
    method: 'PUT',
    body: (params) => webhookChanges(params),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { webhook: mapFigmaWebhook(await response.json()) },
  }),
  outputs: { webhook: FIGMA_WEBHOOK_OUTPUT },
}
