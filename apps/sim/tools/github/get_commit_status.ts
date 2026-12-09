import { githubRefPath, githubRepoPath } from '@/tools/github/request-path'
import { toCommitStatus } from '@/tools/github/resources'
import {
  githubApiKeyParam,
  githubPagingParams,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type { GetCommitStatusParams, GetCommitStatusResponse } from '@/tools/github/types'
import { COMMIT_STATUS_OUTPUT_PROPERTIES } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const getCommitStatusTool: ToolConfig<GetCommitStatusParams, GetCommitStatusResponse> = {
  id: 'github_get_commit_status',
  name: 'GitHub Get Commit Status',
  description:
    'Get the combined commit status for a commit, branch, or tag, with the latest status from each context. Check runs, including GitHub Actions, are not part of it; use List check runs for those.',
  version: '1.0.0',
  effect: 'read',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    ref: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Commit SHA, branch name (heads/BRANCH_NAME), or tag name (tags/TAG_NAME)',
    },
    ...githubPagingParams,
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/commits/${githubRefPath(params.ref, 'ref')}/status`,
        { per_page: params.per_page, page: params.page }
      ),
    method: 'GET',
    headers: githubRestHeaders,
  },

  transformResponse: async (response) => {
    const data = (await response.json()) as GetCommitStatusResponse['output']
    return {
      success: true,
      output: {
        state: data.state,
        sha: data.sha,
        total_count: data.total_count,
        statuses: data.statuses.map(toCommitStatus),
      },
    }
  },

  outputs: {
    state: {
      type: 'string',
      description: 'Combined state: failure, pending (also when there are no statuses), or success',
    },
    sha: { type: 'string', description: 'Commit SHA' },
    total_count: { type: 'number', description: 'Total number of statuses' },
    statuses: {
      type: 'array',
      description: 'Statuses on the commit',
      items: { type: 'object', properties: COMMIT_STATUS_OUTPUT_PROPERTIES },
    },
  },
}
