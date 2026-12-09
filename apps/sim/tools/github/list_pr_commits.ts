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
  GitHubCommitActor,
  GitHubListResponse,
  GitHubPullRequestCommit,
  GitHubUserSummary,
  ListPullRequestItemsParams,
} from '@/tools/github/types'
import { USER_OUTPUT_PROPERTIES } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

function toCommitActor(actor: GitHubCommitActor | null): GitHubCommitActor | null {
  if (!actor) return null
  return { name: actor.name ?? null, email: actor.email ?? null, date: actor.date ?? null }
}

/** GitHub documents an empty object, as well as `null`, for a commit with no linked account. */
function toCommitAccount(account: GitHubUserSummary | null): GitHubUserSummary | null {
  return account?.login ? toUserSummary(account) : null
}

export const listPRCommitsTool: ToolConfig<
  ListPullRequestItemsParams,
  GitHubListResponse<GitHubPullRequestCommit>
> = {
  id: 'github_list_pr_commits',
  name: 'GitHub List PR Commits',
  description:
    'List the commits on a pull request. GitHub returns at most 250 commits; use List commits for larger pull requests.',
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
        `/repos/${githubRepoPath(params.owner, params.repo)}/pulls/${githubPathSegment(params.pullNumber, 'pullNumber')}/commits`,
        { per_page: params.per_page, page: params.page }
      ),
    method: 'GET',
    headers: githubRestHeaders,
  },

  transformResponse: async (response) => {
    const items = (await response.json()) as GitHubPullRequestCommit[]
    return {
      success: true,
      output: {
        items: items.map((item) => ({
          sha: item.sha,
          html_url: item.html_url,
          commit: {
            message: item.commit.message,
            author: toCommitActor(item.commit.author),
            committer: toCommitActor(item.commit.committer),
          },
          author: toCommitAccount(item.author),
          committer: toCommitAccount(item.committer),
          parents: item.parents.map((parent) => ({ sha: parent.sha })),
        })),
        count: items.length,
      },
    }
  },

  outputs: {
    items: {
      type: 'array',
      description: 'Commits on the pull request',
      items: {
        type: 'object',
        properties: {
          sha: { type: 'string', description: 'Commit SHA' },
          html_url: { type: 'string', description: 'GitHub web URL' },
          commit: {
            type: 'object',
            description: 'Git commit data',
            properties: {
              message: { type: 'string', description: 'Commit message' },
              author: {
                type: 'object',
                description: 'Git author',
                nullable: true,
                properties: {
                  name: { type: 'string', description: 'Name', nullable: true },
                  email: { type: 'string', description: 'Email address', nullable: true },
                  date: { type: 'string', description: 'Timestamp', nullable: true },
                },
              },
              committer: {
                type: 'object',
                description: 'Git committer',
                nullable: true,
                properties: {
                  name: { type: 'string', description: 'Name', nullable: true },
                  email: { type: 'string', description: 'Email address', nullable: true },
                  date: { type: 'string', description: 'Timestamp', nullable: true },
                },
              },
            },
          },
          author: {
            type: 'object',
            description: 'GitHub account of the author',
            nullable: true,
            properties: USER_OUTPUT_PROPERTIES,
          },
          committer: {
            type: 'object',
            description: 'GitHub account of the committer',
            nullable: true,
            properties: USER_OUTPUT_PROPERTIES,
          },
          parents: {
            type: 'array',
            description: 'Parent commits',
            items: {
              type: 'object',
              properties: { sha: { type: 'string', description: 'Parent SHA' } },
            },
          },
        },
      },
    },
    count: { type: 'number', description: 'Number of items in this page' },
  },
}
