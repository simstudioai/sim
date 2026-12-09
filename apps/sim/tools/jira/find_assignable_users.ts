import { jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type {
  JiraFindAssignableUsersParams,
  JiraFindAssignableUsersResponse,
} from '@/tools/jira/types'
import { TIMESTAMP_OUTPUT, USER_OUTPUT_PROPERTIES } from '@/tools/jira/types'
import { transformUser } from '@/tools/jira/utils'
import type { ToolConfig } from '@/tools/types'

function findAssignableUsersCall(params: JiraFindAssignableUsersParams) {
  const issue = String(params.issueKey ?? '').trim()
  const project = String(params.projectId ?? '').trim()
  if (!issue && !project) throw new Error('Provide an issue key or a project')
  const isIssueId = /^\d+$/.test(issue)
  return {
    path: '/rest/api/3/user/assignable/search',
    query: {
      query: params.query,
      issueKey: isIssueId ? undefined : issue,
      issueId: isIssueId ? issue : undefined,
      project: issue ? undefined : project,
      startAt: params.startAt,
      maxResults: params.maxResults,
    },
  }
}

export const jiraFindAssignableUsersTool: ToolConfig<
  JiraFindAssignableUsersParams,
  JiraFindAssignableUsersResponse
> = {
  id: 'jira_find_assignable_users',
  name: 'Jira Find Assignable Users',
  description: 'Find users who can be assigned to a Jira issue, or to new issues in a project',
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
      required: true,
      visibility: 'user-or-llm',
      description:
        'Text matched against the start of user attributes such as display name and email address',
    },
    issueKey: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Issue key or ID to find assignees for (e.g., PROJ-123). Takes precedence over projectId',
    },
    projectId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Project ID or key (case sensitive) to find assignees for new issues. Required when issueKey is not set',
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
      description:
        'Maximum number of users to check (default: 50). Fewer may be returned even when more are available',
    },
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(findAssignableUsersCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<unknown[], JiraFindAssignableUsersParams>(
      response,
      params,
      findAssignableUsersCall,
      context
    )
    const users = (data ?? []).map(transformUser).filter((user) => user !== null)

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        users,
        total: users.length,
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    users: {
      type: 'array',
      description: 'Users who can be assigned',
      items: { type: 'object', properties: USER_OUTPUT_PROPERTIES },
    },
    total: { type: 'number', description: 'Number of users returned' },
  },
}
