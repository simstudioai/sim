import { transformComment } from '@/tools/jira/get_comments'
import { jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type { JiraGetCommentParams, JiraGetCommentResponse } from '@/tools/jira/types'
import { COMMENT_OUTPUT, TIMESTAMP_OUTPUT } from '@/tools/jira/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

function getCommentCall(params: JiraGetCommentParams) {
  return {
    path: `/rest/api/3/issue/${safeUrlPathSegment(params.issueKey, 'issueKey')}/comment/${safeUrlPathSegment(params.commentId, 'commentId')}`,
  }
}

export const jiraGetCommentTool: ToolConfig<JiraGetCommentParams, JiraGetCommentResponse> = {
  id: 'jira_get_comment',
  name: 'Jira Get Comment',
  description: 'Get a single comment from a Jira issue',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'jira',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token for Jira',
    },
    domain: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Your Jira domain (e.g., yourcompany.atlassian.net)',
    },
    issueKey: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Jira issue key or ID (e.g., PROJ-123)',
    },
    commentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comment ID',
    },
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(getCommentCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<Record<string, unknown>, JiraGetCommentParams>(
      response,
      params,
      getCommentCall,
      context
    )

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        issueKey: params?.issueKey ?? '',
        comment: transformComment(data ?? {}),
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    issueKey: { type: 'string', description: 'Issue key or ID' },
    comment: COMMENT_OUTPUT,
  },
}
