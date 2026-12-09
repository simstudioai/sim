import { type JiraCall, jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type { JiraCountIssuesParams, JiraCountIssuesResponse } from '@/tools/jira/types'
import { TIMESTAMP_OUTPUT } from '@/tools/jira/types'
import type { ToolConfig } from '@/tools/types'

function countIssuesCall(params: JiraCountIssuesParams): JiraCall {
  return {
    path: '/rest/api/3/search/approximate-count',
    method: 'POST',
    readOnly: true,
    body: { jql: params.jql },
  }
}

export const jiraCountIssuesTool: ToolConfig<JiraCountIssuesParams, JiraCountIssuesResponse> = {
  id: 'jira_count_issues',
  name: 'Jira Count Issues',
  description:
    'Get an estimated count of the Jira issues that match a JQL query. Very recent updates may not be counted yet',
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
    jql: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JQL query to count. It must be bounded by a search restriction (e.g., "project = PROJ AND status = Open")',
    },
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(countIssuesCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<{ count?: number }, JiraCountIssuesParams>(
      response,
      params,
      countIssuesCall,
      context
    )

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        count: data?.count ?? 0,
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    count: { type: 'number', description: 'Estimated number of matching issues' },
  },
}
