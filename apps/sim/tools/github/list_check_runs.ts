import { githubRefPath, githubRepoPath } from '@/tools/github/request-path'
import {
  githubApiKeyParam,
  githubPagingParams,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type {
  GitHubCheckRun,
  GitHubCountedListResponse,
  ListCheckRunsParams,
} from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const listCheckRunsTool: ToolConfig<
  ListCheckRunsParams,
  GitHubCountedListResponse<GitHubCheckRun>
> = {
  id: 'github_list_check_runs',
  name: 'GitHub List Check Runs',
  description:
    'List the check runs for a commit, branch, or tag, such as GitHub Actions jobs. On private repositories this needs a classic token with the repo scope, or a GitHub App token; GitHub does not accept fine-grained personal access tokens here.',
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
    check_name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only return check runs with this name',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only return check runs with this status: queued, in_progress, or completed',
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'latest (default) for the most recent check runs, or all',
    },
    ...githubPagingParams,
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/commits/${githubRefPath(params.ref, 'ref')}/check-runs`,
        {
          check_name: params.check_name,
          status: params.status,
          filter: params.filter,
          per_page: params.per_page,
          page: params.page,
        }
      ),
    method: 'GET',
    headers: githubRestHeaders,
  },

  transformResponse: async (response) => {
    const data = (await response.json()) as { total_count: number; check_runs: GitHubCheckRun[] }
    return {
      success: true,
      output: {
        total_count: data.total_count,
        items: data.check_runs.map((run) => ({
          id: run.id,
          name: run.name,
          head_sha: run.head_sha,
          status: run.status,
          conclusion: run.conclusion ?? null,
          html_url: run.html_url ?? null,
          details_url: run.details_url ?? null,
          started_at: run.started_at ?? null,
          completed_at: run.completed_at ?? null,
          output: {
            title: run.output.title ?? null,
            summary: run.output.summary ?? null,
            annotations_count: run.output.annotations_count,
          },
          app: run.app ? { id: run.app.id, name: run.app.name } : null,
        })),
      },
    }
  },

  outputs: {
    total_count: { type: 'number', description: 'Total number of check runs' },
    items: {
      type: 'array',
      description: 'Check runs',
      items: {
        type: 'object',
        properties: {
          id: {
            type: 'number',
            description: 'Check run ID',
          },
          name: { type: 'string', description: 'Check name' },
          head_sha: { type: 'string', description: 'Commit SHA' },
          status: {
            type: 'string',
            description: 'Status (queued, in_progress, completed, waiting, requested, pending)',
          },
          conclusion: {
            type: 'string',
            description:
              'Conclusion once completed (success, failure, neutral, cancelled, skipped, timed_out, action_required)',
            nullable: true,
          },
          html_url: { type: 'string', description: 'GitHub web URL', nullable: true },
          details_url: { type: 'string', description: 'Details URL', nullable: true },
          started_at: { type: 'string', description: 'Start timestamp', nullable: true },
          completed_at: { type: 'string', description: 'Completion timestamp', nullable: true },
          output: {
            type: 'object',
            description: 'Output reported by the check',
            properties: {
              title: { type: 'string', description: 'Title', nullable: true },
              summary: { type: 'string', description: 'Summary', nullable: true },
              annotations_count: { type: 'number', description: 'Number of annotations' },
            },
          },
          app: {
            type: 'object',
            description: 'GitHub App that created the check run',
            nullable: true,
            properties: {
              id: { type: 'number', description: 'App ID' },
              name: { type: 'string', description: 'App name' },
            },
          },
        },
      },
    },
  },
}
