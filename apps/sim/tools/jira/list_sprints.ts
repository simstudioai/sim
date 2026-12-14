import { type JiraCall, jiraPageOutput, jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type {
  JiraListSprintsParams,
  JiraListSprintsResponse,
  JiraPage,
  JiraRawSprint,
} from '@/tools/jira/types'
import { PAGE_OUTPUT_PROPERTIES, SPRINT_PROPERTIES, TIMESTAMP_OUTPUT } from '@/tools/jira/types'
import { transformSprint } from '@/tools/jira/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

function listSprintsCall(params: JiraListSprintsParams): JiraCall {
  return {
    path: `/rest/agile/1.0/board/${safeUrlPathSegment(params.boardId, 'boardId')}/sprint`,
    query: {
      state: params.state,
      startAt: params.startAt,
      maxResults: params.maxResults,
    },
  }
}

export const jiraListSprintsTool: ToolConfig<JiraListSprintsParams, JiraListSprintsResponse> = {
  id: 'jira_list_sprints',
  name: 'Jira List Sprints',
  description:
    'List the sprints of a Jira Software board, ordered by state: closed, active, then future',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'jira',
    requiredScopes: ['read:sprint:jira-software'],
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
    boardId: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Board ID',
    },
    state: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated sprint states to include: future, active, closed',
    },
    startAt: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Index of the first sprint to return, starting at 0',
    },
    maxResults: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of sprints to return per page',
    },
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(listSprintsCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<JiraPage<JiraRawSprint>, JiraListSprintsParams>(
      response,
      params,
      listSprintsCall,
      context
    )

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        sprints: (data?.values ?? []).map((sprint) => transformSprint(sprint, 0)),
        ...jiraPageOutput(data),
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    sprints: {
      type: 'array',
      description: 'Sprints of the board',
      items: { type: 'object', properties: SPRINT_PROPERTIES },
    },
    ...PAGE_OUTPUT_PROPERTIES,
  },
}
