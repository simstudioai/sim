import type {
  BambooHRGetTimeOffRequestParams,
  BambooHRTimeOffRequestResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  BAMBOOHR_TIME_OFF_REQUEST_OUTPUT,
  bambooHRHeaders,
  bambooHRId,
  bambooHRUrl,
  mapBambooHRTimeOffRequest,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrGetTimeOffRequestTool: ToolConfig<
  BambooHRGetTimeOffRequestParams,
  BambooHRTimeOffRequestResponse
> = {
  id: 'bamboohr_get_time_off_request',
  name: 'BambooHR Get Time Off Request',
  description: 'Read one BambooHR time off request, including its current status.',
  version: '1.0.0',
  effect: 'read',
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
    includeNotes: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Also return the requester's and approver's notes, which can describe health or family matters",
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1/time-off/requests/${bambooHRId(params.timeOffRequestId, 'Time off request ID')}`
      ),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response, params) => ({
    success: true,
    output: {
      request: mapBambooHRTimeOffRequest(await response.json(), params?.includeNotes === true),
    },
  }),

  outputs: {
    request: BAMBOOHR_TIME_OFF_REQUEST_OUTPUT,
  },
}
