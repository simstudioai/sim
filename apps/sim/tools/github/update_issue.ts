import { githubPathSegment, githubRepoPath } from '@/tools/github/request-path'
import type { IssueResponse, UpdateIssueParams, UpdateIssueV2Params } from '@/tools/github/types'
import {
  ISSUE_OUTPUT_PROPERTIES,
  LABEL_OUTPUT,
  MILESTONE_OUTPUT,
  USER_OUTPUT,
} from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

function updateIssueBody(params: UpdateIssueParams): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  if (params.title !== undefined) body.title = params.title
  if (params.body !== undefined) body.body = params.body
  if (params.state) body.state = params.state
  if (params.labels !== undefined) body.labels = params.labels
  if (params.assignees !== undefined) body.assignees = params.assignees
  return body
}

export const updateIssueTool: ToolConfig<UpdateIssueParams, IssueResponse> = {
  id: 'github_update_issue',
  name: 'GitHub Update Issue',
  description: 'Update an existing issue in a GitHub repository',
  version: '1.0.0',
  effect: 'write',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    owner: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Repository owner',
    },
    repo: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Repository name',
    },
    issue_number: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Issue number',
    },
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New issue title',
    },
    body: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New issue description/body',
    },
    state: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Issue state (open or closed)',
    },
    labels: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: 'Array of label names (replaces all existing labels)',
    },
    assignees: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: 'Array of usernames (replaces all existing assignees)',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'GitHub API token',
    },
  },

  request: {
    url: (params) =>
      `https://api.github.com/repos/${githubRepoPath(params.owner, params.repo)}/issues/${githubPathSegment(params.issue_number, 'issue_number')}`,
    method: 'PATCH',
    headers: (params) => ({
      Accept: 'application/vnd.github.v3+json',
      Authorization: `Bearer ${params.apiKey}`,
      'X-GitHub-Api-Version': '2022-11-28',
    }),
    body: updateIssueBody,
  },

  transformResponse: async (response) => {
    const issue = await response.json()

    const labels = issue.labels?.map((label: any) => label.name) || []

    const assignees = issue.assignees?.map((assignee: any) => assignee.login) || []

    const content = `Issue #${issue.number} updated: "${issue.title}"
State: ${issue.state}
URL: ${issue.html_url}
${labels.length > 0 ? `Labels: ${labels.join(', ')}` : ''}
${assignees.length > 0 ? `Assignees: ${assignees.join(', ')}` : ''}`

    return {
      success: true,
      output: {
        content,
        metadata: {
          number: issue.number,
          title: issue.title,
          state: issue.state,
          html_url: issue.html_url,
          labels,
          assignees,
          created_at: issue.created_at,
          updated_at: issue.updated_at,
          closed_at: issue.closed_at,
          body: issue.body,
        },
      },
    }
  },

  outputs: {
    content: { type: 'string', description: 'Human-readable issue update confirmation' },
    metadata: {
      type: 'object',
      description: 'Updated issue metadata',
      properties: {
        number: { type: 'number', description: 'Issue number' },
        title: { type: 'string', description: 'Issue title' },
        state: { type: 'string', description: 'Issue state (open/closed)' },
        html_url: { type: 'string', description: 'GitHub web URL' },
        labels: { type: 'array', description: 'Array of label names' },
        assignees: { type: 'array', description: 'Array of assignee usernames' },
        created_at: { type: 'string', description: 'Creation timestamp' },
        updated_at: { type: 'string', description: 'Last update timestamp' },
        closed_at: { type: 'string', description: 'Closed timestamp' },
        body: { type: 'string', description: 'Issue body/description' },
      },
    },
  },
}

export const updateIssueV2Tool: ToolConfig<UpdateIssueV2Params> = {
  id: 'github_update_issue_v2',
  name: updateIssueTool.name,
  description: updateIssueTool.description,
  version: '2.0.0',
  effect: 'write',
  params: {
    ...updateIssueTool.params,
    state_reason: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Reason for the state change: completed, not_planned, duplicate, or reopened. Ignored unless state changes.',
    },
    milestone: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Milestone number to set on the issue',
    },
  },
  request: {
    ...updateIssueTool.request,
    body: (params) => ({
      ...updateIssueBody(params),
      ...(params.state_reason ? { state_reason: params.state_reason } : {}),
      ...(params.milestone ? { milestone: params.milestone } : {}),
    }),
  },
  oauth: updateIssueTool.oauth,
  transformResponse: async (response: Response) => {
    const issue = await response.json()
    return {
      success: true,
      output: {
        id: issue.id,
        number: issue.number,
        title: issue.title,
        state: issue.state,
        html_url: issue.html_url,
        body: issue.body ?? null,
        user: issue.user,
        labels: issue.labels ?? [],
        assignees: issue.assignees ?? [],
        milestone: issue.milestone ?? null,
        created_at: issue.created_at,
        updated_at: issue.updated_at,
        closed_at: issue.closed_at ?? null,
      },
    }
  },
  outputs: {
    ...ISSUE_OUTPUT_PROPERTIES,
    user: USER_OUTPUT,
    labels: {
      type: 'array',
      description: 'Array of label objects',
      items: LABEL_OUTPUT,
    },
    assignees: {
      type: 'array',
      description: 'Array of assignee objects',
      items: USER_OUTPUT,
    },
    milestone: { ...MILESTONE_OUTPUT, optional: true },
  },
}
