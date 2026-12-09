import { githubRepoPath } from '@/tools/github/request-path'
import type {
  ListWorkflowRunsParams,
  ListWorkflowRunsResponse,
  ListWorkflowRunsV2Params,
} from '@/tools/github/types'
import {
  HEAD_COMMIT_OUTPUT,
  PR_REFERENCE_OUTPUT,
  REFERENCED_WORKFLOW_OUTPUT,
  USER_OUTPUT,
  WORKFLOW_RUN_OUTPUT_PROPERTIES,
} from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

function workflowRunsUrl(params: ListWorkflowRunsParams): string {
  /**
   * A workflow id or filename selects the per-workflow endpoint
   * `GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs`, which
   * accepts the same query filters as the repository-wide `/actions/runs`.
   */
  const workflowId =
    params.workflow_id === undefined || params.workflow_id === null
      ? ''
      : String(params.workflow_id).trim()
  const basePath = `https://api.github.com/repos/${githubRepoPath(params.owner, params.repo)}/actions`
  const url = new URL(
    workflowId === ''
      ? `${basePath}/runs`
      : `${basePath}/workflows/${safeUrlPathSegment(workflowId, 'workflow_id', { allowSeparators: true })}/runs`
  )
  if (params.actor) {
    url.searchParams.append('actor', params.actor)
  }
  if (params.branch) {
    url.searchParams.append('branch', params.branch)
  }
  if (params.event) {
    url.searchParams.append('event', params.event)
  }
  /** `all` is the block's "no filter" option; GitHub has no such status and returns no runs for it. */
  if (params.status && params.status !== 'all') {
    url.searchParams.append('status', params.status)
  }
  if (params.per_page) {
    url.searchParams.append('per_page', Number(params.per_page).toString())
  }
  if (params.page) {
    url.searchParams.append('page', Number(params.page).toString())
  }
  return url.toString()
}

export const listWorkflowRunsTool: ToolConfig<ListWorkflowRunsParams, ListWorkflowRunsResponse> = {
  id: 'github_list_workflow_runs',
  name: 'GitHub List Workflow Runs',
  description:
    'List workflow runs for a repository, or for a single workflow when a workflow ID or filename is given. Supports filtering by actor, branch, event, and status. Returns run details including status, conclusion, and links.',
  version: '1.0.0',
  effect: 'read',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    owner: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Repository owner (user or organization)',
    },
    repo: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Repository name',
    },
    workflow_id: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'The ID of the workflow. You can also pass the workflow file name as a string (e.g., ci.yml). Omit to list runs across the whole repository.',
    },
    actor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by user who triggered the workflow',
    },
    branch: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by branch name',
    },
    event: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by event type (e.g., push, pull_request, workflow_dispatch)',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Filter by check run status or conclusion: queued, in_progress, completed, waiting, requested, pending, success, failure, cancelled, skipped, timed_out, action_required, neutral, or stale. Omit (or pass "all") for every run.',
    },
    per_page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of results per page (default: 30, max: 100)',
      default: 30,
    },
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number of results to fetch (default: 1)',
      default: 1,
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'GitHub Personal Access Token',
    },
  },

  request: {
    url: workflowRunsUrl,
    method: 'GET',
    headers: (params) => ({
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${params.apiKey}`,
      'X-GitHub-Api-Version': '2022-11-28',
    }),
  },

  transformResponse: async (response) => {
    const data = await response.json()

    const statusCounts = data.workflow_runs.reduce((acc: Record<string, number>, run: any) => {
      acc[run.status] = (acc[run.status] || 0) + 1
      return acc
    }, {})

    const conclusionCounts = data.workflow_runs.reduce((acc: Record<string, number>, run: any) => {
      if (run.conclusion) {
        acc[run.conclusion] = (acc[run.conclusion] || 0) + 1
      }
      return acc
    }, {})

    const statusSummary = Object.entries(statusCounts)
      .map(([status, count]) => `${count} ${status}`)
      .join(', ')

    const conclusionSummary = Object.entries(conclusionCounts)
      .map(([conclusion, count]) => `${count} ${conclusion}`)
      .join(', ')

    const content = `Found ${data.total_count} workflow run(s)
Status: ${statusSummary}
${conclusionSummary ? `Conclusion: ${conclusionSummary}` : ''}

Recent runs:
${data.workflow_runs
  .slice(0, 10)
  .map(
    (run: any) =>
      `- Run #${run.run_number}: ${run.name} (${run.status}${run.conclusion ? ` - ${run.conclusion}` : ''})
  Branch: ${run.head_branch}
  Triggered by: ${run.triggering_actor?.login || 'Unknown'}
  URL: ${run.html_url}`
  )
  .join('\n')}`

    return {
      success: true,
      output: {
        content,
        metadata: {
          total_count: data.total_count,
          workflow_runs: data.workflow_runs.map((run: any) => ({
            id: run.id,
            name: run.name,
            status: run.status,
            conclusion: run.conclusion,
            html_url: run.html_url,
            run_number: run.run_number,
          })),
        },
      },
    }
  },

  outputs: {
    content: { type: 'string', description: 'Human-readable workflow runs summary' },
    metadata: {
      type: 'object',
      description: 'Workflow runs metadata',
      properties: {
        total_count: { type: 'number', description: 'Total number of workflow runs' },
        workflow_runs: {
          type: 'array',
          description: 'Array of workflow run objects',
          items: {
            type: 'object',
            properties: {
              id: { type: 'number', description: 'Workflow run ID' },
              name: { type: 'string', description: 'Workflow name' },
              status: { type: 'string', description: 'Run status' },
              conclusion: { type: 'string', description: 'Run conclusion' },
              html_url: { type: 'string', description: 'GitHub web URL' },
              run_number: { type: 'number', description: 'Run number' },
            },
          },
        },
      },
    },
  },
}

export const listWorkflowRunsV2Tool: ToolConfig<ListWorkflowRunsV2Params, any> = {
  id: 'github_list_workflow_runs_v2',
  name: listWorkflowRunsTool.name,
  description: listWorkflowRunsTool.description,
  version: '2.0.0',
  effect: 'read',
  oauth: GITHUB_CREDENTIAL_OAUTH,
  params: {
    ...listWorkflowRunsTool.params,
    created: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only return runs created in this date range, in GitHub search syntax (e.g. >=2024-01-01)',
    },
    head_sha: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only return runs for this commit SHA',
    },
  },
  request: {
    ...listWorkflowRunsTool.request,
    url: (params) => {
      const url = new URL(workflowRunsUrl(params))
      if (params.created) url.searchParams.append('created', params.created)
      if (params.head_sha) url.searchParams.append('head_sha', params.head_sha)
      return url.toString()
    },
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        total_count: data.total_count,
        items: (data.workflow_runs ?? []).map((run: Record<string, unknown>) => ({
          ...run,
          conclusion: run.conclusion ?? null,
          triggering_actor: run.triggering_actor,
          pull_requests: run.pull_requests ?? [],
          referenced_workflows: run.referenced_workflows ?? [],
          head_commit: run.head_commit,
          run_started_at: run.run_started_at,
        })),
      },
    }
  },

  outputs: {
    total_count: { type: 'number', description: 'Total number of workflow runs' },
    items: {
      type: 'array',
      description: 'Array of workflow run objects',
      items: {
        type: 'object',
        properties: {
          ...WORKFLOW_RUN_OUTPUT_PROPERTIES,
          triggering_actor: USER_OUTPUT,
          pull_requests: {
            type: 'array',
            description: 'Associated pull requests',
            items: PR_REFERENCE_OUTPUT,
          },
          referenced_workflows: {
            type: 'array',
            description: 'Referenced workflows',
            items: REFERENCED_WORKFLOW_OUTPUT,
          },
          head_commit: HEAD_COMMIT_OUTPUT,
        },
      },
    },
  },
}
