import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import { COMMENT_OUTPUT } from '@/tools/autodesk_forma/outputs'
import { FORMA_ISSUES_REGION_PARAMS, FORMA_PROJECT_PARAMS } from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaAddIssueCommentParams,
  AutodeskFormaAddIssueCommentResponse,
} from '@/tools/autodesk_forma/types'
import {
  formaPathId,
  formaProjectUrl,
  issuesHeaders,
  mapComment,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaAddIssueCommentTool: ToolConfig<
  AutodeskFormaAddIssueCommentParams,
  AutodeskFormaAddIssueCommentResponse
> = {
  id: 'autodesk_forma_add_issue_comment',
  name: 'Autodesk Forma Add Issue Comment',
  description: 'Add a comment to an Autodesk Construction Cloud issue.',
  version: '1.0.0',
  effect: 'write',
  oauth: AUTODESK_USER_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    ...FORMA_ISSUES_REGION_PARAMS,
    ...FORMA_PROJECT_PARAMS,
    issueId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Issue ID',
    },
    commentText: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comment text (max 10,000 characters)',
    },
  },

  request: {
    url: (params) =>
      formaProjectUrl(
        '/construction/issues/v1',
        params.projectId,
        `/issues/${formaPathId(params.issueId, 'Issue ID')}/comments`
      ),
    method: 'POST',
    headers: (params) => issuesHeaders(params, 'application/json'),
    body: (params) => {
      const body = params.commentText?.trim()
      if (!body) throw new Error('Comment text is required')
      if (body.length > 10_000) throw new Error('Comment text must be at most 10,000 characters')
      return { body }
    },
  },

  transformResponse: async (response) => {
    const data = await response.json()
    return { success: true, output: { comment: mapComment(data) } }
  },

  outputs: {
    comment: COMMENT_OUTPUT,
  },
}
