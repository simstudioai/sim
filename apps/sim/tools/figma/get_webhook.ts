import { ErrorExtractorId } from '@/tools/error-extractors'
import { FIGMA_WEBHOOK_OUTPUT, mapFigmaWebhook } from '@/tools/figma/outputs'
import type { FigmaWebhookIdParams, FigmaWebhookResponse } from '@/tools/figma/types'
import { FIGMA_AUTH_PARAMS, FIGMA_OAUTH, FIGMA_READ, figmaUrl } from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaGetWebhookTool: ToolConfig<FigmaWebhookIdParams, FigmaWebhookResponse> = {
  id: 'figma_get_webhook',
  name: 'Figma Get Webhook',
  description: 'Read a Figma webhook by ID.',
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
    url: (params) => figmaUrl(`/v2/webhooks/${safeUrlPathSegment(params.webhookId, 'webhookId')}`),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { webhook: mapFigmaWebhook(await response.json()) },
  }),
  outputs: { webhook: FIGMA_WEBHOOK_OUTPUT },
}
