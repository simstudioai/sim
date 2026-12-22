import type {
  BambooHRDenyTimeOffRequestParams,
  BambooHRTimeOffRequestResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_TIME_OFF_REQUEST_OUTPUT,
  bambooHRId,
  bambooHRJsonHeaders,
  bambooHRUrl,
  mapBambooHRTimeOffRequest,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrDenyTimeOffRequestTool: ToolConfig<
  BambooHRDenyTimeOffRequestParams,
  BambooHRTimeOffRequestResponse
> = {
  id: 'bamboohr_deny_time_off_request',
  name: 'BambooHR Deny Time Off Request',
  description: 'Deny a BambooHR time off request. A denial is final.',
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
    managerNote: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Note recorded on the request, up to 1024 characters',
    },
    bypass: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Deny with your permission to bypass approvers, when you are not on the current approval step',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1/time-off/requests/${bambooHRId(params.timeOffRequestId, 'Time off request ID')}/denials`
      ),
    method: 'POST',
    headers: bambooHRJsonHeaders,
    body: (params) => ({
      ...(params.managerNote?.trim() ? { managerNote: params.managerNote.trim() } : {}),
      ...(params.bypass === true ? { bypass: true } : {}),
    }),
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
