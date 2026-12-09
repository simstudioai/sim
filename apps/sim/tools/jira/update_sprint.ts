import { filterUndefined } from '@sim/utils/object'
import { type JiraCall, jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type { JiraUpdateSprintParams, JiraUpdateSprintResponse } from '@/tools/jira/types'
import { SPRINT_PROPERTIES, SUCCESS_OUTPUT, TIMESTAMP_OUTPUT } from '@/tools/jira/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

interface RawSprint {
  id?: number
  self?: string
  state?: string
  name?: string
  originBoardId?: number
  goal?: string
  startDate?: string
  endDate?: string
  completeDate?: string
}

function updateSprintCall(params: JiraUpdateSprintParams): JiraCall {
  const body = filterUndefined({
    name: params.name || undefined,
    goal: params.goal || undefined,
    state: params.state || undefined,
    startDate: params.startDate || undefined,
    endDate: params.endDate || undefined,
  })
  if (Object.keys(body).length === 0) throw new Error('Provide at least one sprint field to update')
  return {
    path: `/rest/agile/1.0/sprint/${safeUrlPathSegment(params.sprintId, 'sprintId')}`,
    method: 'POST',
    body,
  }
}

export const jiraUpdateSprintTool: ToolConfig<JiraUpdateSprintParams, JiraUpdateSprintResponse> = {
  id: 'jira_update_sprint',
  name: 'Jira Update Sprint',
  description:
    'Update, start, or complete a Jira Software sprint. Fields left out keep their value',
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
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New sprint name',
    },
    goal: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New sprint goal',
    },
    state: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        '"active" starts a future sprint that has a start and end date; "closed" completes an active sprint',
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New start as an ISO 8601 timestamp with timezone. Ignored for closed sprints',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New end as an ISO 8601 timestamp with timezone. Ignored for closed sprints',
    },
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(updateSprintCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<RawSprint, JiraUpdateSprintParams>(
      response,
      params,
      updateSprintCall,
      context
    )

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        sprint: {
          id: data?.id ?? Number(params?.sprintId),
          self: data?.self ?? null,
          state: data?.state ?? null,
          name: data?.name ?? null,
          originBoardId: data?.originBoardId ?? null,
          goal: data?.goal ?? null,
          startDate: data?.startDate ?? null,
          endDate: data?.endDate ?? null,
          completeDate: data?.completeDate ?? null,
        },
        success: true,
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    success: SUCCESS_OUTPUT,
    sprint: { type: 'object', description: 'Updated sprint', properties: SPRINT_PROPERTIES },
  },
}
