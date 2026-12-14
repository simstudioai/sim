import { type JiraCall, jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type {
  JiraMoveIssuesToSprintParams,
  JiraMoveIssuesToSprintResponse,
} from '@/tools/jira/types'
import { SUCCESS_OUTPUT, TIMESTAMP_OUTPUT } from '@/tools/jira/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

function moveIssuesToSprintCall(params: JiraMoveIssuesToSprintParams): JiraCall {
  if (!Array.isArray(params.issueKeys) || params.issueKeys.length === 0) {
    throw new Error('Provide at least one issue to move')
  }
  if (params.issueKeys.length > 50) throw new Error('At most 50 issues can be moved at once')
  return {
    path: `/rest/agile/1.0/sprint/${safeUrlPathSegment(params.sprintId, 'sprintId')}/issue`,
    method: 'POST',
    body: {
      issues: params.issueKeys,
      rankBeforeIssue: params.rankBeforeIssue || undefined,
      rankAfterIssue: params.rankAfterIssue || undefined,
    },
  }
}

export const jiraMoveIssuesToSprintTool: ToolConfig<
  JiraMoveIssuesToSprintParams,
  JiraMoveIssuesToSprintResponse
> = {
  id: 'jira_move_issues_to_sprint',
  name: 'Jira Move Issues to Sprint',
  description: 'Move up to 50 Jira issues into an open or active sprint',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'jira',
    requiredScopes: ['write:sprint:jira-software'],
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token for Jira',
    },
    domain: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Your Jira domain (e.g., yourcompany.atlassian.net)',
    },
    sprintId: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Sprint ID',
    },
    issueKeys: {
      type: 'array',
      required: true,
      visibility: 'user-or-llm',
      items: { type: 'string' },
      description: 'Issue keys or IDs to move (max: 50)',
    },
    rankBeforeIssue: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Rank the moved issues before this issue key or ID',
    },
    rankAfterIssue: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Rank the moved issues after this issue key or ID',
    },
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(moveIssuesToSprintCall),

  transformResponse: async (response, params, context) => {
    await readJiraResponse(response, params, moveIssuesToSprintCall, context)

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        sprintId: Number(params?.sprintId),
        issueKeys: params?.issueKeys ?? [],
        success: true,
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    success: SUCCESS_OUTPUT,
    sprintId: { type: 'number', description: 'Sprint the issues were moved to' },
    issueKeys: { type: 'array', description: 'Moved issues', items: { type: 'string' } },
  },
}
