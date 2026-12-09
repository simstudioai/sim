import { githubPathSegment, githubRepoPath } from '@/tools/github/request-path'
import { toCommitStatus, toUserSummary } from '@/tools/github/resources'
import {
  githubApiKeyParam,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type { CreateCommitStatusParams, CreateCommitStatusResponse } from '@/tools/github/types'
import { COMMIT_STATUS_OUTPUT_PROPERTIES, USER_OUTPUT_PROPERTIES } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const createCommitStatusTool: ToolConfig<
  CreateCommitStatusParams,
  CreateCommitStatusResponse
> = {
  id: 'github_create_commit_status',
  name: 'GitHub Create Commit Status',
  description: 'Set a commit status, such as the result of an external build or review.',
  version: '1.0.0',
  effect: 'write',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    sha: { type: 'string', required: true, visibility: 'user-or-llm', description: 'Commit SHA' },
    state: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Status state: error, failure, pending, or success',
    },
    target_url: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'URL to link from the status',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Short description of the status',
    },
    context: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Label that separates this status from other systems (default: default)',
    },
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/statuses/${githubPathSegment(params.sha, 'sha')}`
      ),
    method: 'POST',
    headers: githubRestHeaders,
    body: (params) => ({
      state: params.state,
      ...(params.target_url ? { target_url: params.target_url } : {}),
      ...(params.description ? { description: params.description } : {}),
      ...(params.context ? { context: params.context } : {}),
    }),
  },

  transformResponse: async (response) => {
    const status = (await response.json()) as CreateCommitStatusResponse['output']
    return {
      success: true,
      output: { ...toCommitStatus(status), creator: toUserSummary(status.creator) },
    }
  },

  outputs: {
    ...COMMIT_STATUS_OUTPUT_PROPERTIES,
    creator: {
      type: 'object',
      description: 'User who created the status',
      nullable: true,
      properties: USER_OUTPUT_PROPERTIES,
    },
  },
}
