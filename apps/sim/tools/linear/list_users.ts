import type { LinearListUsersParams, LinearListUsersResponse } from '@/tools/linear/types'
import { PAGE_INFO_OUTPUT, USER_FULL_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { containsText, linearAuthorizationHeader } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearListUsersTool: ToolConfig<LinearListUsersParams, LinearListUsersResponse> = {
  id: 'linear_list_users',
  name: 'Linear List Users',
  description: 'List all users in the Linear workspace',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    includeDisabled: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include disabled/inactive users',
    },
    first: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of users to return (default: 50)',
    },
    after: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Cursor for pagination',
    },
    nameFilter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only users whose name, display name, or email contains this text (case-insensitive)',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: (params) => {
      if (!params.accessToken) {
        throw new Error('Missing access token for Linear API request')
      }
      return {
        'Content-Type': 'application/json',
        Authorization: linearAuthorizationHeader(params.accessToken),
      }
    },
    body: (params) => {
      const matchingText = containsText(params.nameFilter)
      return {
        query: `
        query ListUsers($filter: UserFilter, $includeDisabled: Boolean, $first: Int, $after: String) {
          users(filter: $filter, includeDisabled: $includeDisabled, first: $first, after: $after) {
            nodes {
              id
              name
              email
              displayName
              active
              admin
              avatarUrl
            }
            pageInfo {
              hasNextPage
              endCursor
            }
          }
        }
      `,
        variables: {
          includeDisabled: params.includeDisabled || false,
          filter: matchingText
            ? {
                or: [
                  { name: matchingText },
                  { displayName: matchingText },
                  { email: matchingText },
                ],
              }
            : undefined,
          first: params.first ? Number(params.first) : 50,
          after: params.after?.trim() || undefined,
        },
      }
    },
  },

  transformResponse: async (response) => {
    const data = await response.json()

    if (data.errors) {
      return {
        success: false,
        error: data.errors[0]?.message || 'Failed to list users',
        output: {},
      }
    }

    const result = data.data.users
    return {
      success: true,
      output: {
        users: result.nodes,
        pageInfo: {
          hasNextPage: result.pageInfo.hasNextPage,
          endCursor: result.pageInfo.endCursor,
        },
      },
    }
  },

  outputs: {
    users: {
      type: 'array',
      description: 'Array of workspace users',
      items: {
        type: 'object',
        properties: USER_FULL_OUTPUT_PROPERTIES,
      },
    },
    pageInfo: PAGE_INFO_OUTPUT,
  },
}
