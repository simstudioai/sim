import { jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type {
  JiraGetProjectStatusesParams,
  JiraGetProjectStatusesResponse,
} from '@/tools/jira/types'
import { ISSUE_TYPE_STATUSES_PROPERTIES, TIMESTAMP_OUTPUT } from '@/tools/jira/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

interface RawIssueTypeStatuses {
  id?: string
  name?: string
  subtask?: boolean
  statuses?: Array<{
    id?: string
    name?: string
    description?: string | null
    statusCategory?: { key?: string; name?: string } | null
  }>
}

function getProjectStatusesCall(params: JiraGetProjectStatusesParams) {
  return {
    path: `/rest/api/3/project/${safeUrlPathSegment(params.projectId, 'projectId')}/statuses`,
  }
}

export const jiraGetProjectStatusesTool: ToolConfig<
  JiraGetProjectStatusesParams,
  JiraGetProjectStatusesResponse
> = {
  id: 'jira_get_project_statuses',
  name: 'Jira Get Project Statuses',
  description: 'List the valid statuses of a Jira project, grouped by issue type',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'jira',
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
    projectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Project ID or key (case sensitive)',
    },
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(getProjectStatusesCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<RawIssueTypeStatuses[], JiraGetProjectStatusesParams>(
      response,
      params,
      getProjectStatusesCall,
      context
    )

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        issueTypes: (data ?? []).map((type) => ({
          id: type.id ?? '',
          name: type.name ?? '',
          subtask: type.subtask ?? false,
          statuses: (type.statuses ?? []).map((status) => ({
            id: status.id ?? '',
            name: status.name ?? '',
            description: status.description ?? null,
            categoryKey: status.statusCategory?.key ?? null,
            categoryName: status.statusCategory?.name ?? null,
          })),
        })),
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    issueTypes: {
      type: 'array',
      description: 'Issue types in the project with their valid statuses',
      items: { type: 'object', properties: ISSUE_TYPE_STATUSES_PROPERTIES },
    },
  },
}
