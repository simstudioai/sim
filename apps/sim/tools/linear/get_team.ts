import type {
  LinearGetTeamParams,
  LinearGetTeamResponse,
  LinearTeamDetail,
} from '@/tools/linear/types'
import { TEAM_DETAIL_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearGetTeamTool: ToolConfig<LinearGetTeamParams, LinearGetTeamResponse> = {
  id: 'linear_get_team',
  name: 'Linear Get Team',
  description: 'Get a Linear team with its settings and active cycle',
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
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          query GetTeam($id: String!) {
            team(id: $id) {
              id
              name
              key
              description
              visibility
              timezone
              cyclesEnabled
              triageEnabled
              issueEstimationType
              createdAt
              updatedAt
              archivedAt
              parent { id name }
              activeCycle { id number name }
              defaultIssueState { id name type }
            }
          }
        `,
      variables: { id: params.teamId.trim() },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<LinearTeamDetail>(response, 'team', 'Team not found')
    return { success: true, output: { team: result } }
  },

  outputs: {
    team: { type: 'object', description: 'The team', properties: TEAM_DETAIL_OUTPUT_PROPERTIES },
  },
}
