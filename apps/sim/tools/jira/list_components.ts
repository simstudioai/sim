import { jiraPageOutput, jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type {
  JiraListComponentsParams,
  JiraListComponentsResponse,
  JiraPage,
} from '@/tools/jira/types'
import {
  PAGE_OUTPUT_PROPERTIES,
  PROJECT_COMPONENT_PROPERTIES,
  TIMESTAMP_OUTPUT,
} from '@/tools/jira/types'
import { transformUser } from '@/tools/jira/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

interface RawComponent {
  id?: string
  name?: string
  description?: string | null
  issueCount?: number
  assigneeType?: string
  lead?: unknown
  self?: string
}

function listComponentsCall(params: JiraListComponentsParams) {
  return {
    path: `/rest/api/3/project/${safeUrlPathSegment(params.projectId, 'projectId')}/component`,
    query: { startAt: params.startAt, maxResults: params.maxResults, query: params.query },
  }
}

export const jiraListComponentsTool: ToolConfig<
  JiraListComponentsParams,
  JiraListComponentsResponse
> = {
  id: 'jira_list_components',
  name: 'Jira List Components',
  description: 'List the components of a Jira project with their leads and issue counts',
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
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only components whose name or description matches this text (case insensitive)',
    },
    startAt: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Index of the first item to return (default: 0)',
    },
    maxResults: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of items to return per page (default: 50)',
    },
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(listComponentsCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<JiraPage<RawComponent>, JiraListComponentsParams>(
      response,
      params,
      listComponentsCall,
      context
    )

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        components: (data?.values ?? []).map((component) => ({
          id: component.id ?? '',
          name: component.name ?? '',
          description: component.description ?? null,
          issueCount: component.issueCount ?? null,
          assigneeType: component.assigneeType ?? null,
          lead: transformUser(component.lead),
          self: component.self ?? null,
        })),
        ...jiraPageOutput(data),
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    components: {
      type: 'array',
      description: 'Components in the project',
      items: { type: 'object', properties: PROJECT_COMPONENT_PROPERTIES },
    },
    ...PAGE_OUTPUT_PROPERTIES,
  },
}
