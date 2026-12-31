import type {
  BambooHRApproveTimeOffRequestParams,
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

export const bamboohrApproveTimeOffRequestTool: ToolConfig<
  BambooHRApproveTimeOffRequestParams,
  BambooHRTimeOffRequestResponse
> = {
  id: 'bamboohr_approve_time_off_request',
  name: 'BambooHR Approve Time Off Request',
  description:
    'Approve a BambooHR time off request. It completes your approval step, and stays REQUESTED while other approvers remain unless you bypass them.',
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
      description: 'Complete every remaining approval step too, if you are allowed to',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1/time-off/requests/${bambooHRId(params.timeOffRequestId, 'Time off request ID')}/approvals`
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
