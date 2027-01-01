import { ErrorExtractorId } from '@/tools/error-extractors'
import { FIGMA_WEBHOOK_OUTPUT, mapFigmaWebhook } from '@/tools/figma/outputs'
import type { FigmaCreateWebhookParams, FigmaWebhookResponse } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_OAUTH,
  FIGMA_WRITE,
  figmaUrl,
  figmaWebhookContext,
  figmaWebhookEvent,
  figmaWebhookStatus,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'

export const figmaCreateWebhookTool: ToolConfig<FigmaCreateWebhookParams, FigmaWebhookResponse> = {
  id: 'figma_create_webhook',
  name: 'Figma Create Webhook',
  description:
    'Create a webhook that POSTs to your endpoint when a Figma event happens on a team, project or file. Figma sends a PING right away unless the webhook is created PAUSED.',
  version: '1.0.0',
  effect: 'write',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: {
    ...FIGMA_AUTH_PARAMS,
    eventType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Event to send: FILE_UPDATE, FILE_VERSION_UPDATE, FILE_DELETE, LIBRARY_PUBLISH, FILE_COMMENT or DEV_MODE_STATUS_UPDATE',
    },
    context: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'What to watch: team, project or file',
    },
    contextId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the team, project or file to watch',
    },
    endpoint: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'URL that receives the events, up to 2048 characters',
    },
    passcode: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description:
        'Secret Figma sends back with every event so your endpoint can check it came from Figma, up to 100 characters',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ACTIVE (default) or PAUSED',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Name or description of the webhook, up to 150 characters',
    },
  },
  request: {
    ...FIGMA_WRITE,
    url: () => figmaUrl('/v2/webhooks'),
    method: 'POST',
    body: (params) => {
      const status = figmaWebhookStatus(params.status)
      const description = params.description?.trim()
      return {
        event_type: figmaWebhookEvent(params.eventType),
        context: figmaWebhookContext(params.context),
        context_id: params.contextId.trim(),
        endpoint: params.endpoint.trim(),
        passcode: params.passcode,
        ...(status ? { status } : {}),
        ...(description ? { description } : {}),
      }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { webhook: mapFigmaWebhook(await response.json()) },
  }),
  outputs: { webhook: FIGMA_WEBHOOK_OUTPUT },
}
