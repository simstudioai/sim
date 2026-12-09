import type {
  LinearCreateInitiativeUpdateParams,
  LinearCreateInitiativeUpdateResponse,
  LinearStatusUpdate,
} from '@/tools/linear/types'
import { STATUS_UPDATE_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { definedFields, linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearCreateInitiativeUpdateTool: ToolConfig<
  LinearCreateInitiativeUpdateParams,
  LinearCreateInitiativeUpdateResponse
> = {
  id: 'linear_create_initiative_update',
  name: 'Linear Create Initiative Update',
  description: 'Post a status update on a Linear initiative',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    initiativeId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Initiative ID to post the update on',
    },
    body: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Update message in Markdown',
    },
    health: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Initiative health: onTrack, atRisk, or offTrack (default: onTrack)',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation CreateInitiativeUpdate($input: InitiativeUpdateCreateInput!) {
            initiativeUpdateCreate(input: $input) {
              success
              initiativeUpdate {
                id
                body
                health
                url
                createdAt
                updatedAt
                user { id name }
              }
            }
          }
        `,
      variables: {
        input: definedFields({
          initiativeId: params.initiativeId.trim(),
          body: params.body,
          health: params.health,
        }),
      },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ initiativeUpdate: LinearStatusUpdate }>(
      response,
      'initiativeUpdateCreate',
      'Initiative update creation was not successful'
    )
    return { success: true, output: { update: result.initiativeUpdate } }
  },

  outputs: {
    update: {
      type: 'object',
      description: 'The created initiative update',
      properties: STATUS_UPDATE_OUTPUT_PROPERTIES,
    },
  },
}
