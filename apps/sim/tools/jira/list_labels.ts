import { jiraPageOutput, jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type { JiraListLabelsParams, JiraListLabelsResponse, JiraPage } from '@/tools/jira/types'
import { PAGE_OUTPUT_PROPERTIES, TIMESTAMP_OUTPUT } from '@/tools/jira/types'
import type { ToolConfig } from '@/tools/types'

function listLabelsCall(params: JiraListLabelsParams) {
  return {
    path: '/rest/api/3/label',
    query: { startAt: params.startAt, maxResults: params.maxResults, query: params.query },
  }
}

export const jiraListLabelsTool: ToolConfig<JiraListLabelsParams, JiraListLabelsResponse> = {
  id: 'jira_list_labels',
  name: 'Jira List Labels',
  description: 'List the labels in use on the Jira site',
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
      description: 'Only labels that start with this text (case insensitive)',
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
      description: 'Maximum number of items to return per page (default: 1000)',
    },
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(listLabelsCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<JiraPage<string>, JiraListLabelsParams>(
      response,
      params,
      listLabelsCall,
      context
    )

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        labels: data?.values ?? [],
        ...jiraPageOutput(data),
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    labels: { type: 'array', description: 'Label names', items: { type: 'string' } },
    ...PAGE_OUTPUT_PROPERTIES,
  },
}
