import { githubPathSegment, githubRepoPath } from '@/tools/github/request-path'
import {
  githubApiKeyParam,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type { UpdatePRBranchParams, UpdatePRBranchResponse } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const updatePRBranchTool: ToolConfig<UpdatePRBranchParams, UpdatePRBranchResponse> = {
  id: 'github_update_pr_branch',
  name: 'GitHub Update PR Branch',
  description: 'Update a pull request branch by merging the latest base branch into it.',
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
    expected_head_sha: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'SHA the head of the pull request must match; the update is refused if it does not',
    },
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/pulls/${githubPathSegment(params.pullNumber, 'pullNumber')}/update-branch`
      ),
    method: 'PUT',
    headers: githubRestHeaders,
    body: (params) =>
      params.expected_head_sha ? { expected_head_sha: params.expected_head_sha } : {},
  },

  transformResponse: async (response) => {
    const data = (await response.json()) as { message?: string; url?: string }
    return { success: true, output: { message: data.message ?? null, url: data.url ?? null } }
  },

  outputs: {
    message: { type: 'string', description: 'Result message from GitHub', nullable: true },
    url: { type: 'string', description: 'URL returned by GitHub', nullable: true },
  },
}
