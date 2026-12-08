import type {
  LinearConnection,
  LinearListTeamMembersParams,
  LinearListTeamMembersResponse,
  LinearUserDetail,
} from '@/tools/linear/types'
import { PAGE_INFO_OUTPUT, USER_DETAIL_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, linearPage, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearListTeamMembersTool: ToolConfig<
  LinearListTeamMembersParams,
  LinearListTeamMembersResponse
> = {
  id: 'linear_list_team_members',
  name: 'Linear List Team Members',
  description: 'List the members of a Linear team',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    teamId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Team ID (UUID) or key (e.g., ENG)',
    },
    first: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of results to return (default: 50, max: 250)',
    },
    after: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Cursor for the next page',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          query ListTeamMembers($id: String!, $first: Int, $after: String) {
            team(id: $id) {
              members(first: $first, after: $after) {
                nodes {
                  id
                  name
                  email
                  displayName
                  active
                  admin
                  guest
                  title
                  timezone
                  avatarUrl
                  url
                }
                pageInfo { hasNextPage endCursor }
              }
            }
          }
        `,
      variables: { id: params.teamId.trim(), ...linearPage(params) },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ members: LinearConnection<LinearUserDetail> }>(
      response,
      'team',
      'Team not found'
    )
    return {
      success: true,
      output: { users: result.members.nodes, pageInfo: result.members.pageInfo },
    }
  },

  outputs: {
    users: {
      type: 'array',
      description: 'Team members',
      items: { type: 'object', properties: USER_DETAIL_OUTPUT_PROPERTIES },
    },
    pageInfo: PAGE_INFO_OUTPUT,
  },
}
