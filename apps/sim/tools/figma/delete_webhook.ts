import { ErrorExtractorId } from '@/tools/error-extractors'
import { FIGMA_WEBHOOK_OUTPUT, mapFigmaWebhook } from '@/tools/figma/outputs'
import type { FigmaWebhookIdParams, FigmaWebhookResponse } from '@/tools/figma/types'
import { FIGMA_AUTH_PARAMS, FIGMA_OAUTH, FIGMA_WRITE, figmaUrl } from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaDeleteWebhookTool: ToolConfig<FigmaWebhookIdParams, FigmaWebhookResponse> = {
  id: 'figma_delete_webhook',
  name: 'Figma Delete Webhook',
  description: 'Delete a Figma webhook. This cannot be undone.',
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
  },
  request: {
    ...FIGMA_WRITE,
    url: (params) => figmaUrl(`/v2/webhooks/${safeUrlPathSegment(params.webhookId, 'webhookId')}`),
    method: 'DELETE',
  },
  transformResponse: async (response) => ({
    success: true,
    output: { webhook: mapFigmaWebhook(await response.json()) },
  }),
  outputs: { webhook: { ...FIGMA_WEBHOOK_OUTPUT, description: 'The webhook that was deleted' } },
}
