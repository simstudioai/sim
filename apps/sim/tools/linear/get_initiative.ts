import type {
  LinearGetInitiativeParams,
  LinearGetInitiativeResponse,
  LinearInitiativeDetail,
} from '@/tools/linear/types'
import { INITIATIVE_DETAIL_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearGetInitiativeTool: ToolConfig<
  LinearGetInitiativeParams,
  LinearGetInitiativeResponse
> = {
  id: 'linear_get_initiative',
  name: 'Linear Get Initiative',
  description: 'Get a Linear initiative with its overview and up to 50 projects',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    initiativeId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Initiative ID (UUID) or URL slug',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          query GetInitiative($id: String!) {
            initiative(id: $id) {
              id
              name
              description
              status
              health
              priority
              targetDate
              url
              createdAt
              updatedAt
              startedAt
              completedAt
              archivedAt
              owner { id name }
              leadTeam { id name }
              content
              projects(first: 50) {
                nodes { id name }
              }
            }
          }
        `,
      variables: { id: params.initiativeId.trim() },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<
      Omit<LinearInitiativeDetail, 'projects'> & {
        projects: { nodes: LinearInitiativeDetail['projects'] }
      }
    >(response, 'initiative', 'Initiative not found')
    return { success: true, output: { initiative: { ...result, projects: result.projects.nodes } } }
  },

  outputs: {
    initiative: {
      type: 'object',
      description: 'The initiative',
      properties: INITIATIVE_DETAIL_OUTPUT_PROPERTIES,
    },
  },
}
