import { githubPathSegment, githubRepoPath } from '@/tools/github/request-path'
import {
  githubApiKeyParam,
  githubPagingParams,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type {
  GitHubCountedListResponse,
  GitHubWorkflowJob,
  ListWorkflowJobsParams,
} from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const listWorkflowJobsTool: ToolConfig<
  ListWorkflowJobsParams,
  GitHubCountedListResponse<GitHubWorkflowJob>
> = {
  id: 'github_list_workflow_jobs',
  name: 'GitHub List Workflow Jobs',
  description: 'List the jobs of a GitHub Actions workflow run with the result of each step.',
  version: '1.0.0',
  effect: 'read',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    run_id: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Workflow run ID',
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'latest (default) for jobs from the most recent execution of the run, or all',
    },
    ...githubPagingParams,
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/actions/runs/${githubPathSegment(params.run_id, 'run_id')}/jobs`,
        { filter: params.filter, per_page: params.per_page, page: params.page }
      ),
    method: 'GET',
    headers: githubRestHeaders,
  },

  transformResponse: async (response) => {
    const data = (await response.json()) as { total_count: number; jobs: GitHubWorkflowJob[] }
    return {
      success: true,
      output: {
        total_count: data.total_count,
        items: data.jobs.map((job) => ({
          id: job.id,
          run_id: job.run_id,
          name: job.name,
          status: job.status,
          conclusion: job.conclusion ?? null,
          html_url: job.html_url ?? null,
          head_sha: job.head_sha,
          head_branch: job.head_branch ?? null,
          workflow_name: job.workflow_name ?? null,
          runner_name: job.runner_name ?? null,
          labels: job.labels ?? [],
          created_at: job.created_at ?? null,
          started_at: job.started_at,
          completed_at: job.completed_at ?? null,
          steps: (job.steps ?? []).map((step) => ({
            number: step.number,
            name: step.name,
            status: step.status,
            conclusion: step.conclusion ?? null,
            started_at: step.started_at ?? null,
            completed_at: step.completed_at ?? null,
          })),
        })),
      },
    }
  },

  outputs: {
    total_count: { type: 'number', description: 'Total number of jobs' },
    items: {
      type: 'array',
      description: 'Workflow jobs',
      items: {
        type: 'object',
        properties: {
          id: { type: 'number', description: 'Job ID' },
          run_id: { type: 'number', description: 'Workflow run ID' },
          name: { type: 'string', description: 'Job name' },
          status: {
            type: 'string',
            description: 'Status (queued, in_progress, completed, waiting, requested, pending)',
          },
          conclusion: { type: 'string', description: 'Conclusion once completed', nullable: true },
          html_url: { type: 'string', description: 'GitHub web URL', nullable: true },
          head_sha: { type: 'string', description: 'Commit SHA' },
          head_branch: { type: 'string', description: 'Branch name', nullable: true },
          workflow_name: { type: 'string', description: 'Workflow name', nullable: true },
          runner_name: { type: 'string', description: 'Runner name', nullable: true },
          labels: {
            type: 'array',
            description: 'Runner labels',
            items: { type: 'string', description: 'Label' },
          },
          created_at: { type: 'string', description: 'Creation timestamp', nullable: true },
          started_at: { type: 'string', description: 'Start timestamp' },
          completed_at: { type: 'string', description: 'Completion timestamp', nullable: true },
          steps: {
            type: 'array',
            description: 'Job steps',
            items: {
              type: 'object',
              properties: {
                number: { type: 'number', description: 'Step number' },
                name: { type: 'string', description: 'Step name' },
                status: { type: 'string', description: 'Status (queued, in_progress, completed)' },
                conclusion: {
                  type: 'string',
                  description: 'Conclusion once completed',
                  nullable: true,
                },
                started_at: { type: 'string', description: 'Start timestamp', nullable: true },
                completed_at: {
                  type: 'string',
                  description: 'Completion timestamp',
                  nullable: true,
                },
              },
            },
          },
        },
      },
    },
  },
}
