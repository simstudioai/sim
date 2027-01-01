import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  FIGMA_PAGINATION_PROPERTIES,
  FIGMA_WEBHOOK_PROPERTIES,
  mapFigmaPagination,
  mapFigmaWebhook,
} from '@/tools/figma/outputs'
import type { FigmaListWebhooksParams, FigmaListWebhooksResponse } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_OAUTH,
  FIGMA_READ,
  figmaUrl,
  figmaWebhookContext,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'

/** Figma lists webhooks either for one context or for a whole plan, never both. */
function webhookQuery(params: FigmaListWebhooksParams) {
  const context = figmaWebhookContext(params.context)
  const contextId = params.contextId?.trim() || undefined
  const planApiId = params.planApiId?.trim() || undefined
  if (planApiId && (context || contextId)) {
    throw new Error('Use either planApiId or context with contextId, not both')
  }
  if (!planApiId && !(context && contextId)) {
    throw new Error('Give a context and contextId, or a planApiId')
  }
  return {
    context,
    context_id: contextId,
    plan_api_id: planApiId,
    cursor: planApiId ? params.cursor?.trim() : undefined,
  }
}

export const figmaListWebhooksTool: ToolConfig<FigmaListWebhooksParams, FigmaListWebhooksResponse> =
  {
    id: 'figma_list_webhooks',
    name: 'Figma List Webhooks',
    description:
      'List the webhooks on a Figma team, project or file, or every webhook in a plan you can access (paged).',
    version: '1.0.0',
    effect: 'read',
    oauth: FIGMA_OAUTH,
    errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
    params: {
      ...FIGMA_AUTH_PARAMS,
      context: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'What the webhooks are attached to: team, project or file. Use with contextId',
      },
      contextId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'ID of the team, project or file',
      },
      planApiId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'ID of your plan, to list webhooks across every context you can access. Cannot be combined with context',
      },
      cursor: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'With planApiId: the nextPage or prevPage value from the previous response',
      },
    },
    request: {
      ...FIGMA_READ,
      url: (params) => figmaUrl('/v2/webhooks', webhookQuery(params)),
    },
    transformResponse: async (response) => {
      const data = toRecord(await response.json())
      return {
        success: true,
        output: {
          webhooks: toArray(data.webhooks).map(mapFigmaWebhook),
          ...mapFigmaPagination(data.pagination),
        },
      }
    },
    outputs: {
      webhooks: {
        type: 'array',
        description: 'Webhooks',
        items: { type: 'object', properties: FIGMA_WEBHOOK_PROPERTIES },
      },
      ...FIGMA_PAGINATION_PROPERTIES,
    },
  }
