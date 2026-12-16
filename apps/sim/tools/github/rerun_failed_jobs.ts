import { githubPathSegment, githubRepoPath } from '@/tools/github/request-path'
import {
  githubApiKeyParam,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type { RerunFailedJobsParams, RerunFailedJobsResponse } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const rerunFailedJobsTool: ToolConfig<RerunFailedJobsParams, RerunFailedJobsResponse> = {
  id: 'github_rerun_failed_jobs',
  name: 'GitHub Rerun Failed Jobs',
  description:
    'Rerun all failed jobs, and the jobs that depend on them, in a GitHub Actions workflow run.',
  version: '1.0.0',
  effect: 'write',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    run_id: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Workflow run ID',
    },
    enable_debug_logging: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Enable debug logging for the rerun (default false)',
    },
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/actions/runs/${githubPathSegment(params.run_id, 'run_id')}/rerun-failed-jobs`
      ),
    method: 'POST',
    headers: githubRestHeaders,
    body: (params) =>
      params.enable_debug_logging === undefined
        ? {}
        : { enable_debug_logging: params.enable_debug_logging },
  },

  transformResponse: async (response, params) => {
    return {
      success: true,
      output: { rerun_requested: response.status === 201, run_id: params?.run_id ?? null },
    }
  },

  outputs: {
    rerun_requested: { type: 'boolean', description: 'Whether the rerun was requested' },
    run_id: { type: 'number', description: 'Workflow run ID', nullable: true },
  },
}
