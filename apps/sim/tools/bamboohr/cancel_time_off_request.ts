import type {
  BambooHRTimeOffRequestIdParams,
  BambooHRTimeOffRequestResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_TIME_OFF_REQUEST_OUTPUT,
  bambooHRHeaders,
  bambooHRId,
  bambooHRUrl,
  mapBambooHRTimeOffRequest,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrCancelTimeOffRequestTool: ToolConfig<
  BambooHRTimeOffRequestIdParams,
  BambooHRTimeOffRequestResponse
> = {
  id: 'bamboohr_cancel_time_off_request',
  name: 'BambooHR Cancel Time Off Request',
  description:
    'Cancel a BambooHR time off request that is still requested, or approved but not yet started.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    timeOffRequestId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Time off request ID',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1/time-off/requests/${bambooHRId(params.timeOffRequestId, 'Time off request ID')}/cancellations`
      ),
    method: 'POST',
    headers: bambooHRHeaders,
  },

  dryRunOutput: (params) => ({
    request: { id: String(params.timeOffRequestId ?? '').trim() },
  }),

  transformResponse: async (response) => ({
    success: true,
    output: { request: mapBambooHRTimeOffRequest(await response.json()) },
  }),

  outputs: {
    request: BAMBOOHR_TIME_OFF_REQUEST_OUTPUT,
  },
}
