import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_METRIC_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoGetMetricParams, KlaviyoMetricResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoMetric,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/get_metric */
export const klaviyoGetMetricTool: ToolConfig<KlaviyoGetMetricParams, KlaviyoMetricResponse> = {
  id: 'klaviyo_get_metric',
  name: 'Klaviyo Get Metric',
  description: 'Get a Klaviyo metric by ID.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    metricId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Klaviyo metric ID',
    },
  },
  request: {
    url: (params) => klaviyoUrl(`/metrics/${safeUrlPathSegment(params.metricId, 'metricId')}`),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { metric: mapKlaviyoMetric(await readKlaviyoData(response)) },
  }),
  outputs: {
    metric: { type: 'json', description: 'The metric', properties: KLAVIYO_METRIC_PROPERTIES },
  },
}
