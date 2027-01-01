import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_METRIC_PROPERTIES, KLAVIYO_NEXT_CURSOR_OUTPUT } from '@/tools/klaviyo/outputs'
import {
  KLAVIYO_ACCESS_TOKEN_PARAM,
  KLAVIYO_CURSOR_PARAM,
  klaviyoFilterParam,
} from '@/tools/klaviyo/params'
import type { KlaviyoListMetricsParams, KlaviyoMetricsResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoMetric,
  readKlaviyoPage,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/get_metrics */
export const klaviyoListMetricsTool: ToolConfig<KlaviyoListMetricsParams, KlaviyoMetricsResponse> =
  {
    id: 'klaviyo_list_metrics',
    name: 'Klaviyo List Metrics',
    description:
      'List the metrics (event types such as Placed Order or Opened Email) in a Klaviyo account, up to 200 per page, optionally filtered by integration.',
    version: '1.0.0',
    effect: 'read',
    errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
    oauth: KLAVIYO_OAUTH,
    params: {
      ...KLAVIYO_ACCESS_TOKEN_PARAM,
      ...klaviyoFilterParam(
        'integration.name and integration.category (equals)',
        'equals(integration.name,"Shopify")'
      ),
      ...KLAVIYO_CURSOR_PARAM,
    },
    request: {
      url: (params) =>
        klaviyoUrl('/metrics', { filter: params.filter, 'page[cursor]': params.pageCursor }),
      ...KLAVIYO_READ,
    },
    transformResponse: async (response) => {
      const { items, nextCursor } = await readKlaviyoPage(response)
      return { success: true, output: { metrics: items.map(mapKlaviyoMetric), nextCursor } }
    },
    outputs: {
      metrics: {
        type: 'array',
        description: 'Metrics on this page',
        items: { type: 'json', properties: KLAVIYO_METRIC_PROPERTIES },
      },
      nextCursor: KLAVIYO_NEXT_CURSOR_OUTPUT,
    },
  }
