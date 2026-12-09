import { githubPathSegment, githubRepoPath } from '@/tools/github/request-path'
import { toUserSummary } from '@/tools/github/resources'
import {
  githubApiKeyParam,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type {
  GitHubReviewCommentReply,
  ReplyPRCommentParams,
  ReplyPRCommentResponse,
} from '@/tools/github/types'
import { USER_OUTPUT_PROPERTIES } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const replyPRCommentTool: ToolConfig<ReplyPRCommentParams, ReplyPRCommentResponse> = {
  id: 'github_reply_pr_comment',
  name: 'GitHub Reply to PR Comment',
  description: 'Reply to a review comment on a pull request.',
  version: '1.0.0',
  effect: 'write',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    pullNumber: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Pull request number',
    },
    comment_id: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of a top-level review comment; replies to replies are not supported',
    },
    body: { type: 'string', required: true, visibility: 'user-or-llm', description: 'Reply text' },
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/pulls/${githubPathSegment(params.pullNumber, 'pullNumber')}/comments/${githubPathSegment(params.comment_id, 'comment_id')}/replies`
      ),
    method: 'POST',
    headers: githubRestHeaders,
    body: (params) => ({ body: params.body }),
  },

  transformResponse: async (response) => {
    const comment = (await response.json()) as GitHubReviewCommentReply
    return {
      success: true,
      output: {
        id: comment.id,
        in_reply_to_id: comment.in_reply_to_id ?? null,
        pull_request_review_id: comment.pull_request_review_id ?? null,
        body: comment.body,
        html_url: comment.html_url,
        path: comment.path,
        commit_id: comment.commit_id,
        user: toUserSummary(comment.user),
        created_at: comment.created_at,
        updated_at: comment.updated_at,
      },
    }
  },

  outputs: {
    id: { type: 'number', description: 'Comment ID' },
    in_reply_to_id: { type: 'number', description: 'ID of the comment replied to', nullable: true },
    pull_request_review_id: { type: 'number', description: 'Review ID', nullable: true },
    body: { type: 'string', description: 'Comment text' },
    html_url: { type: 'string', description: 'GitHub web URL' },
    path: { type: 'string', description: 'File path' },
    commit_id: { type: 'string', description: 'Commit SHA' },
    user: {
      type: 'object',
      description: 'Comment author',
      nullable: true,
      properties: USER_OUTPUT_PROPERTIES,
    },
    created_at: { type: 'string', description: 'Creation timestamp' },
    updated_at: { type: 'string', description: 'Last update timestamp' },
  },
}
