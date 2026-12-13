import type { LinearUpdateCycleParams, LinearUpdateCycleResponse } from '@/tools/linear/types'
import { CYCLE_DETAIL_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { definedUpdateFields, linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearUpdateCycleTool: ToolConfig<LinearUpdateCycleParams, LinearUpdateCycleResponse> =
  {
    id: 'linear_update_cycle',
    name: 'Linear Update Cycle',
    description: 'Update the name, description, or dates of a Linear cycle',
    version: '1.0.0',
    effect: 'write',

    oauth: {
      required: true,
      provider: 'linear',
    },

    params: {
      cycleId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Cycle ID to update',
      },
      name: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'New cycle name',
      },
      description: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'New cycle description',
      },
      startsAt: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'New start time (ISO 8601). Cannot change on an active or completed cycle',
      },
      endsAt: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'New end time (ISO 8601). Cannot change on a completed cycle',
      },
    },

    request: {
      url: 'https://api.linear.app/graphql',
      method: 'POST',
      headers: linearHeaders,
      body: (params) => ({
        query: `
          mutation UpdateCycle($id: String!, $input: CycleUpdateInput!) {
            cycleUpdate(id: $id, input: $input) {
              success
              cycle {
                id
                number
                name
                description
                startsAt
                endsAt
                completedAt
                progress
                createdAt
                team { id name }
              }
            }
          }
        `,
        variables: {
          id: params.cycleId.trim(),
          input: definedUpdateFields({
            name: params.name,
            description: params.description,
            startsAt: params.startsAt,
            endsAt: params.endsAt,
          }),
        },
      }),
    },

    transformResponse: async (response) => {
      const result = await readLinearField<LinearUpdateCycleResponse['output']>(
        response,
        'cycleUpdate',
        'Cycle update was not successful'
      )
      return { success: true, output: { cycle: result.cycle } }
    },

    outputs: {
      cycle: {
        type: 'object',
        description: 'The updated cycle',
        properties: CYCLE_DETAIL_OUTPUT_PROPERTIES,
      },
    },
  }
