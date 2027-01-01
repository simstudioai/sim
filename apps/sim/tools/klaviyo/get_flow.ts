import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_FLOW_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoFlowResponse, KlaviyoGetFlowParams } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoFlow,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/get_flow */
export const klaviyoGetFlowTool: ToolConfig<KlaviyoGetFlowParams, KlaviyoFlowResponse> = {
  id: 'klaviyo_get_flow',
  name: 'Klaviyo Get Flow',
  description:
    'Get a Klaviyo flow by ID, optionally with its full definition of triggers and actions.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    flowId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Klaviyo flow ID',
    },
    includeDefinition: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include the flow definition (triggers, profile filter, actions)',
    },
  },
  request: {
    url: (params) =>
      klaviyoUrl(`/flows/${safeUrlPathSegment(params.flowId, 'flowId')}`, {
        'additional-fields[flow]': params.includeDefinition ? 'definition' : undefined,
      }),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { flow: mapKlaviyoFlow(await readKlaviyoData(response)) },
  }),
  outputs: {
    flow: { type: 'json', description: 'The flow', properties: KLAVIYO_FLOW_PROPERTIES },
  },
}
