import type {
  BambooHRAddTimeOffRequestCommentParams,
  BambooHRAddTimeOffRequestCommentResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_TIME_OFF_REQUEST_COMMENT_OUTPUT,
  bambooHRId,
  bambooHRJsonHeaders,
  bambooHRUrl,
  mapBambooHRTimeOffRequestComment,
} from '@/tools/bamboohr/utils'
import { dryRunId } from '@/tools/dry-run'
import type { ToolConfig } from '@/tools/types'

function commentText(params: BambooHRAddTimeOffRequestCommentParams): string {
  const comment = params.comment?.trim()
  if (!comment) throw new Error('Comment must not be empty')
  return comment
}

export const bamboohrAddTimeOffRequestCommentTool: ToolConfig<
  BambooHRAddTimeOffRequestCommentParams,
  BambooHRAddTimeOffRequestCommentResponse
> = {
  id: 'bamboohr_add_time_off_request_comment',
  name: 'BambooHR Add Time Off Request Comment',
  description: 'Add a comment to a BambooHR time off request.',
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
    comment: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comment text',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1/time-off/requests/${bambooHRId(params.timeOffRequestId, 'Time off request ID')}/comments`
      ),
    method: 'POST',
    headers: bambooHRJsonHeaders,
    body: (params) => ({ comment: commentText(params) }),
  },

  dryRunOutput: (params) => ({
    comment: {
      id: dryRunId('time_off_request_comment'),
      employeeId: null,
      comment: commentText(params),
      createdAt: null,
    },
  }),

  transformResponse: async (response) => ({
    success: true,
    output: { comment: mapBambooHRTimeOffRequestComment(await response.json()) },
  }),

  outputs: {
    comment: BAMBOOHR_TIME_OFF_REQUEST_COMMENT_OUTPUT,
  },
}
