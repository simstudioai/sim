import { jiraPageOutput, jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type { JiraListFiltersParams, JiraListFiltersResponse, JiraPage } from '@/tools/jira/types'
import {
  FILTER_ITEM_PROPERTIES,
  PAGE_OUTPUT_PROPERTIES,
  TIMESTAMP_OUTPUT,
} from '@/tools/jira/types'
import { transformUser } from '@/tools/jira/utils'
import type { ToolConfig } from '@/tools/types'

interface RawFilter {
  id?: string
  name?: string
  description?: string | null
  jql?: string
  owner?: unknown
  favourite?: boolean
  viewUrl?: string
  self?: string
}

function listFiltersCall(params: JiraListFiltersParams) {
  return {
    path: '/rest/api/3/filter/search',
    query: {
      startAt: params.startAt,
      maxResults: params.maxResults,
      filterName: params.query,
      accountId: params.accountId,
      expand: 'description,favourite,jql,owner,viewUrl',
    },
  }
}

export const jiraListFiltersTool: ToolConfig<JiraListFiltersParams, JiraListFiltersResponse> = {
  id: 'jira_list_filters',
  name: 'Jira List Filters',
  description: 'List saved Jira filters visible to the connected account, with the JQL of each',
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
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only filters whose name matches this text',
    },
    accountId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only filters owned by this user account ID',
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

  request: jiraRequest(listFiltersCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<JiraPage<RawFilter>, JiraListFiltersParams>(
      response,
      params,
      listFiltersCall,
      context
    )

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        filters: (data?.values ?? []).map((filter) => ({
          id: filter.id ?? '',
          name: filter.name ?? '',
          description: filter.description ?? null,
          jql: filter.jql ?? null,
          owner: transformUser(filter.owner),
          favourite: filter.favourite ?? null,
          viewUrl: filter.viewUrl ?? null,
          self: filter.self ?? '',
        })),
        ...jiraPageOutput(data),
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    filters: {
      type: 'array',
      description: 'Saved filters. Use the jql of one with Search Issues',
      items: { type: 'object', properties: FILTER_ITEM_PROPERTIES },
    },
    ...PAGE_OUTPUT_PROPERTIES,
  },
}
