import type {
  LinearInitiative,
  LinearUpdateInitiativeParams,
  LinearUpdateInitiativeResponse,
} from '@/tools/linear/types'
import { INITIATIVE_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import {
  definedUpdateFields,
  linearHeaders,
  linearNumber,
  readLinearField,
} from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearUpdateInitiativeTool: ToolConfig<
  LinearUpdateInitiativeParams,
  LinearUpdateInitiativeResponse
> = {
  id: 'linear_update_initiative',
  name: 'Linear Update Initiative',
  description: 'Update a Linear initiative',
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
      description: 'Initiative ID to update',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New name',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New short plain-text summary',
    },
    content: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New overview in Markdown. Replaces the current overview',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New status: Proposed, Planned, Active, Completed, or Canceled',
    },
    ownerId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID of the new owner',
    },
    priority: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Priority (0=No priority, 1=Urgent, 2=High, 3=Medium, 4=Low)',
    },
    targetDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New target date (YYYY-MM-DD)',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation UpdateInitiative($id: String!, $input: InitiativeUpdateInput!) {
            initiativeUpdate(id: $id, input: $input) {
              success
              initiative {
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
              }
            }
          }
        `,
      variables: {
        id: params.initiativeId.trim(),
        input: definedUpdateFields({
          name: params.name,
          description: params.description,
          content: params.content,
          status: params.status,
          ownerId: params.ownerId,
          priority: linearNumber(params.priority),
          targetDate: params.targetDate,
        }),
      },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ initiative: LinearInitiative }>(
      response,
      'initiativeUpdate',
      'Initiative update was not successful'
    )
    return { success: true, output: { initiative: result.initiative } }
  },

  outputs: {
    initiative: {
      type: 'object',
      description: 'The updated initiative',
      properties: INITIATIVE_OUTPUT_PROPERTIES,
    },
  },
}
