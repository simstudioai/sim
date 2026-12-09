import { type JiraCall, jiraPageOutput, jiraRequest, readJiraResponse } from '@/tools/jira/request'
import type { JiraListBoardsParams, JiraListBoardsResponse, JiraPage } from '@/tools/jira/types'
import { BOARD_ITEM_PROPERTIES, PAGE_OUTPUT_PROPERTIES, TIMESTAMP_OUTPUT } from '@/tools/jira/types'
import type { ToolConfig } from '@/tools/types'

interface RawBoard {
  id?: number
  name?: string
  type?: string
  isPrivate?: boolean
  location?: {
    displayName?: string
    projectId?: number
    projectKey?: string
    projectName?: string
    userAccountId?: string
  }
  self?: string
}

function listBoardsCall(params: JiraListBoardsParams): JiraCall {
  return {
    path: '/rest/agile/1.0/board',
    query: {
      projectKeyOrId: params.projectId,
      type: params.type,
      name: params.name,
      startAt: params.startAt,
      maxResults: params.maxResults,
    },
  }
}

export const jiraListBoardsTool: ToolConfig<JiraListBoardsParams, JiraListBoardsResponse> = {
  id: 'jira_list_boards',
  name: 'Jira List Boards',
  description: 'List Jira Software boards, optionally filtered by project, type, or name',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'jira',
    requiredScopes: ['read:board-scope:jira-software', 'read:project:jira'],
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
      required: false,
      visibility: 'user-or-llm',
      description: 'Only boards whose filter references this project ID or key',
    },
    type: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only boards of this type: scrum, kanban, or simple',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only boards whose name fully or partially matches this text',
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
      description: 'Maximum number of boards to return per page (default: 50)',
    },
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  request: jiraRequest(listBoardsCall),

  transformResponse: async (response, params, context) => {
    const data = await readJiraResponse<JiraPage<RawBoard>, JiraListBoardsParams>(
      response,
      params,
      listBoardsCall,
      context
    )

    return {
      success: true,
      output: {
        ts: new Date().toISOString(),
        boards: (data?.values ?? []).map((board) => ({
          id: board.id ?? 0,
          name: board.name ?? null,
          type: board.type ?? null,
          isPrivate: board.isPrivate ?? null,
          location: board.location
            ? {
                displayName: board.location.displayName ?? null,
                projectId: board.location.projectId ?? null,
                projectKey: board.location.projectKey ?? null,
                projectName: board.location.projectName ?? null,
                userAccountId: board.location.userAccountId ?? null,
              }
            : null,
          self: board.self ?? null,
        })),
        ...jiraPageOutput(data),
      },
    }
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    boards: {
      type: 'array',
      description: 'Boards the connected account can view',
      items: { type: 'object', properties: BOARD_ITEM_PROPERTIES },
    },
    ...PAGE_OUTPUT_PROPERTIES,
  },
}
