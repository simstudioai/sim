import { type JiraCall, jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type { JiraGetSprintParams, JiraGetSprintResponse, JiraRawSprint } from '@/tools/jira/types'
import { SPRINT_PROPERTIES, TIMESTAMP_OUTPUT } from '@/tools/jira/types'
import { transformSprint } from '@/tools/jira/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

function getSprintCall(params: JiraGetSprintParams): JiraCall {
  return {
    path: `/rest/agile/1.0/sprint/${safeUrlPathSegment(params.sprintId, 'sprintId')}`,
  }
}

export const jiraGetSprintTool: ToolConfig<JiraGetSprintParams, JiraGetSprintResponse> = {
  id: 'jira_get_sprint',
  name: 'Jira Get Sprint',
  description: 'Get the name, state, goal, and dates of a Jira Software sprint',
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
    sprintId: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Sprint ID',
    },
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(getSprintCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<JiraRawSprint, JiraGetSprintParams>(
      response,
      params,
      getSprintCall,
      context
    )

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        sprint: transformSprint(data, Number(params?.sprintId)),
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    sprint: { type: 'object', description: 'The sprint', properties: SPRINT_PROPERTIES },
  },
}
