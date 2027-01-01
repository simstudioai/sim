import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_FLOW_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoFlowResponse, KlaviyoUpdateFlowStatusParams } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  klaviyoHeaders,
  klaviyoTrimmed,
  klaviyoUrl,
  mapKlaviyoFlow,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/update_flow */
export const klaviyoUpdateFlowStatusTool: ToolConfig<
  KlaviyoUpdateFlowStatusParams,
  KlaviyoFlowResponse
> = {
  id: 'klaviyo_update_flow_status',
  name: 'Klaviyo Update Flow Status',
  description:
    'Set a Klaviyo flow and all its actions to draft, manual, or live. A live flow sends its messages to the people who trigger it.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    flowId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the flow to update',
    },
    status: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'New status: draft, manual, or live',
    },
  },
  request: {
    url: (params) => klaviyoUrl(`/flows/${safeUrlPathSegment(params.flowId, 'flowId')}`),
    method: 'PATCH',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => ({
      data: {
        type: 'flow',
        id: klaviyoTrimmed(params.flowId),
        attributes: { status: klaviyoTrimmed(params.status) },
      },
    }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { flow: mapKlaviyoFlow(await readKlaviyoData(response)) },
  }),
  outputs: {
    flow: { type: 'json', description: 'The updated flow', properties: KLAVIYO_FLOW_PROPERTIES },
  },
}
