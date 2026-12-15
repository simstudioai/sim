import { toRecord } from '@sim/utils/object'
import type {
  BambooHRAddApplicationCommentParams,
  BambooHRAddApplicationCommentResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  bambooHRId,
  bambooHRIdOrNull,
  bambooHRJsonHeaders,
  bambooHRUrl,
} from '@/tools/bamboohr/utils'
import { dryRunId } from '@/tools/dry-run'
import type { ToolConfig } from '@/tools/types'

function commentText(params: BambooHRAddApplicationCommentParams): string {
  const comment = params.comment?.trim()
  if (!comment) throw new Error('Comment must not be empty')
  return comment
}

export const bamboohrAddApplicationCommentTool: ToolConfig<
  BambooHRAddApplicationCommentParams,
  BambooHRAddApplicationCommentResponse
> = {
  id: 'bamboohr_add_application_comment',
  name: 'BambooHR Add Application Comment',
  description:
    'Add a comment to a BambooHR job application. You need access to the hiring settings.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    applicationId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Application ID',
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
        `/api/v1/applicant_tracking/applications/${bambooHRId(params.applicationId, 'Application ID')}/comments`
      ),
    method: 'POST',
    headers: bambooHRJsonHeaders,
    body: (params) => ({ type: 'comment', comment: commentText(params) }),
  },

  dryRunOutput: (params) => {
    commentText(params)
    return {
      applicationId: String(params.applicationId ?? '').trim(),
      commentId: dryRunId('application_comment'),
    }
  },

  transformResponse: async (response, params) => ({
    success: true,
    output: {
      applicationId: String(params?.applicationId ?? '').trim(),
      commentId: bambooHRIdOrNull(toRecord(await response.json()).id),
    },
  }),

  outputs: {
    applicationId: { type: 'string', description: 'Application ID' },
    commentId: { type: 'string', description: 'New comment ID', nullable: true },
  },
}
