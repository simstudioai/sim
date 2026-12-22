import { toArray, toRecord } from '@sim/utils/object'
import type {
  BambooHRListTimeOffRequestCommentsResponse,
  BambooHRTimeOffRequestIdParams,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  BAMBOOHR_TIME_OFF_REQUEST_COMMENT_OUTPUT,
  bambooHRHeaders,
  bambooHRId,
  bambooHRUrl,
  mapBambooHRTimeOffRequestComment,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrListTimeOffRequestCommentsTool: ToolConfig<
  BambooHRTimeOffRequestIdParams,
  BambooHRListTimeOffRequestCommentsResponse
> = {
  id: 'bamboohr_list_time_off_request_comments',
  name: 'BambooHR List Time Off Request Comments',
  description:
    'List the comments on a BambooHR time off request, oldest first. Comments can describe health or family matters.',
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
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1/time-off/requests/${bambooHRId(params.timeOffRequestId, 'Time off request ID')}/comments`
      ),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => ({
    success: true,
    output: {
      comments: toArray(toRecord(await response.json()).data).map(mapBambooHRTimeOffRequestComment),
    },
  }),

  outputs: {
    comments: {
      type: 'array',
      description: 'Comments, oldest first',
      items: BAMBOOHR_TIME_OFF_REQUEST_COMMENT_OUTPUT,
    },
  },
}
