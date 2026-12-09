import { githubRefPath, githubRepoPath } from '@/tools/github/request-path'
import { toUserSummary } from '@/tools/github/resources'
import {
  githubApiKeyParam,
  githubPagingParams,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type {
  GitHubCommitPullRequest,
  GitHubListResponse,
  ListCommitPullsParams,
} from '@/tools/github/types'
import { USER_OUTPUT_PROPERTIES } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const listCommitPullsTool: ToolConfig<
  ListCommitPullsParams,
  GitHubListResponse<GitHubCommitPullRequest>
> = {
  id: 'github_list_commit_pulls',
  name: 'GitHub List Pull Requests for Commit',
  description:
    'List the pull requests associated with a commit. For a commit on the default branch this is the merged pull request that introduced it.',
  version: '1.0.0',
  effect: 'read',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    sha: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Commit SHA, or a branch name',
    },
    ...githubPagingParams,
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/commits/${githubRefPath(params.sha, 'sha')}/pulls`,
        { per_page: params.per_page, page: params.page }
      ),
    method: 'GET',
    headers: githubRestHeaders,
  },

  transformResponse: async (response) => {
    const items = (await response.json()) as GitHubCommitPullRequest[]
    return {
      success: true,
      output: {
        items: items.map((pull) => ({
          id: pull.id,
          number: pull.number,
          title: pull.title,
          state: pull.state,
          draft: pull.draft ?? false,
          html_url: pull.html_url,
          body: pull.body ?? null,
          user: toUserSummary(pull.user),
          head: { ref: pull.head.ref, sha: pull.head.sha },
          base: { ref: pull.base.ref, sha: pull.base.sha },
          merge_commit_sha: pull.merge_commit_sha ?? null,
          created_at: pull.created_at,
          updated_at: pull.updated_at,
          closed_at: pull.closed_at ?? null,
          merged_at: pull.merged_at ?? null,
        })),
        count: items.length,
      },
    }
  },

  outputs: {
    items: {
      type: 'array',
      description: 'Pull requests',
      items: {
        type: 'object',
        properties: {
          id: { type: 'number', description: 'Pull request ID' },
          number: { type: 'number', description: 'Pull request number' },
          title: { type: 'string', description: 'Title' },
          state: { type: 'string', description: 'State (open/closed)' },
          draft: { type: 'boolean', description: 'Whether the pull request is a draft' },
          html_url: { type: 'string', description: 'GitHub web URL' },
          body: { type: 'string', description: 'Description', nullable: true },
          user: {
            type: 'object',
            description: 'Author',
            nullable: true,
            properties: USER_OUTPUT_PROPERTIES,
          },
          head: {
            type: 'object',
            description: 'Head branch',
            properties: {
              ref: { type: 'string', description: 'Branch name' },
              sha: { type: 'string', description: 'Commit SHA' },
            },
          },
          base: {
            type: 'object',
            description: 'Base branch',
            properties: {
              ref: { type: 'string', description: 'Branch name' },
              sha: { type: 'string', description: 'Commit SHA' },
            },
          },
          merge_commit_sha: { type: 'string', description: 'Merge commit SHA', nullable: true },
          created_at: { type: 'string', description: 'Creation timestamp' },
          updated_at: { type: 'string', description: 'Last update timestamp' },
          closed_at: { type: 'string', description: 'Close timestamp', nullable: true },
          merged_at: { type: 'string', description: 'Merge timestamp', nullable: true },
        },
      },
    },
    count: { type: 'number', description: 'Number of items in this page' },
  },
}
