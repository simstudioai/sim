import { jiraPageOutput, jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type {
  JiraListVersionsParams,
  JiraListVersionsResponse,
  JiraPage,
  JiraRawVersion,
} from '@/tools/jira/types'
import {
  PAGE_OUTPUT_PROPERTIES,
  PROJECT_VERSION_PROPERTIES,
  TIMESTAMP_OUTPUT,
} from '@/tools/jira/types'
import { transformVersion } from '@/tools/jira/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

function listVersionsCall(params: JiraListVersionsParams) {
  return {
    path: `/rest/api/3/project/${safeUrlPathSegment(params.projectId, 'projectId')}/version`,
    query: {
      startAt: params.startAt,
      maxResults: params.maxResults,
      query: params.query,
      status: params.status,
      orderBy: params.orderBy,
      expand: 'issuesstatus',
    },
  }
}

export const jiraListVersionsTool: ToolConfig<JiraListVersionsParams, JiraListVersionsResponse> = {
  id: 'jira_list_versions',
  name: 'Jira List Versions',
  description:
    'List the versions (releases) of a Jira project with their release status and issue counts',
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
      description: 'Only versions whose name or description matches this text (case insensitive)',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated version statuses to include: released, unreleased, archived',
    },
    orderBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Field to sort by: description, name, releaseDate, sequence, or startDate. Prefix with "-" for descending order',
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

  request: jiraRequest(listVersionsCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<JiraPage<JiraRawVersion>, JiraListVersionsParams>(
      response,
      params,
      listVersionsCall,
      context
    )

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        versions: (data?.values ?? []).map(transformVersion),
        ...jiraPageOutput(data),
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    versions: {
      type: 'array',
      description: 'Versions in the project',
      items: { type: 'object', properties: PROJECT_VERSION_PROPERTIES },
    },
    ...PAGE_OUTPUT_PROPERTIES,
  },
}
