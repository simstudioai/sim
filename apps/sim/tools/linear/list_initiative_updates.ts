import type {
  LinearConnection,
  LinearListInitiativeUpdatesParams,
  LinearListInitiativeUpdatesResponse,
  LinearStatusUpdate,
} from '@/tools/linear/types'
import { PAGE_INFO_OUTPUT, STATUS_UPDATE_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, linearPage, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearListInitiativeUpdatesTool: ToolConfig<
  LinearListInitiativeUpdatesParams,
  LinearListInitiativeUpdatesResponse
> = {
  id: 'linear_list_initiative_updates',
  name: 'Linear List Initiative Updates',
  description: 'List the status updates posted on a Linear initiative',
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
      description: 'Initiative ID',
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
          query ListInitiativeUpdates($id: String!, $first: Int, $after: String) {
            initiative(id: $id) {
              initiativeUpdates(first: $first, after: $after) {
                nodes {
                  id
                  body
                  health
                  url
                  createdAt
                  updatedAt
                  user { id name }
                }
                pageInfo { hasNextPage endCursor }
              }
            }
          }
        `,
      variables: { id: params.initiativeId.trim(), ...linearPage(params) },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{
      initiativeUpdates: LinearConnection<LinearStatusUpdate>
    }>(response, 'initiative', 'Initiative not found')
    return {
      success: true,
      output: {
        updates: result.initiativeUpdates.nodes,
        pageInfo: result.initiativeUpdates.pageInfo,
      },
    }
  },

  outputs: {
    updates: {
      type: 'array',
      description: 'Initiative updates',
      items: { type: 'object', properties: STATUS_UPDATE_OUTPUT_PROPERTIES },
    },
    pageInfo: PAGE_INFO_OUTPUT,
  },
}
