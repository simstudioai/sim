import { jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type { JiraGetCurrentUserParams, JiraGetCurrentUserResponse } from '@/tools/jira/types'
import { TIMESTAMP_OUTPUT, USER_OUTPUT } from '@/tools/jira/types'
import { transformUser } from '@/tools/jira/utils'
import type { ToolConfig } from '@/tools/types'

function getCurrentUserCall() {
  return { path: '/rest/api/3/myself' }
}

export const jiraGetCurrentUserTool: ToolConfig<
  JiraGetCurrentUserParams,
  JiraGetCurrentUserResponse
> = {
  id: 'jira_get_current_user',
  name: 'Jira Get Current User',
  description: 'Get the Jira user the connected account belongs to',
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
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(getCurrentUserCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<Record<string, unknown>, JiraGetCurrentUserParams>(
      response,
      params,
      getCurrentUserCall,
      context
    )

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        user: transformUser(data),
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    user: USER_OUTPUT,
  },
}
