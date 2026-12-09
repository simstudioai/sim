import { githubPathSegment, githubRepoPath } from '@/tools/github/request-path'
import { toUserSummary } from '@/tools/github/resources'
import {
  githubApiKeyParam,
  githubPagingParams,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type {
  GitHubListResponse,
  GitHubPullRequestReview,
  ListPullRequestItemsParams,
} from '@/tools/github/types'
import { USER_OUTPUT_PROPERTIES } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const listPRReviewsTool: ToolConfig<
  ListPullRequestItemsParams,
  GitHubListResponse<GitHubPullRequestReview>
> = {
  id: 'github_list_pr_reviews',
  name: 'GitHub List PR Reviews',
  description: 'List the reviews on a pull request in chronological order.',
  version: '1.0.0',
  effect: 'read',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    pullNumber: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Pull request number',
    },
    ...githubPagingParams,
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/pulls/${githubPathSegment(params.pullNumber, 'pullNumber')}/reviews`,
        { per_page: params.per_page, page: params.page }
      ),
    method: 'GET',
    headers: githubRestHeaders,
  },

  transformResponse: async (response) => {
    const items = (await response.json()) as GitHubPullRequestReview[]
    return {
      success: true,
      output: {
        items: items.map((review) => ({
          id: review.id,
          user: toUserSummary(review.user),
          state: review.state,
          body: review.body,
          html_url: review.html_url,
          commit_id: review.commit_id ?? null,
          submitted_at: review.submitted_at ?? null,
          author_association: review.author_association,
        })),
        count: items.length,
      },
    }
  },

  outputs: {
    items: {
      type: 'array',
      description: 'Pull request reviews',
      items: {
        type: 'object',
        properties: {
          id: { type: 'number', description: 'Review ID' },
          user: {
            type: 'object',
            description: 'Reviewer',
            nullable: true,
            properties: USER_OUTPUT_PROPERTIES,
          },
          state: { type: 'string', description: 'Review state, such as APPROVED' },
          body: { type: 'string', description: 'Review text' },
          html_url: { type: 'string', description: 'GitHub web URL' },
          commit_id: { type: 'string', description: 'Reviewed commit SHA', nullable: true },
          submitted_at: { type: 'string', description: 'Submission timestamp', nullable: true },
          author_association: {
            type: 'string',
            description: 'How the reviewer is associated with the repository',
          },
        },
      },
    },
    count: { type: 'number', description: 'Number of items in this page' },
  },
}
