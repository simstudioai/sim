import type {
  LinearCreateInitiativeParams,
  LinearCreateInitiativeResponse,
  LinearInitiative,
} from '@/tools/linear/types'
import { INITIATIVE_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { definedFields, linearHeaders, linearNumber, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearCreateInitiativeTool: ToolConfig<
  LinearCreateInitiativeParams,
  LinearCreateInitiativeResponse
> = {
  id: 'linear_create_initiative',
  name: 'Linear Create Initiative',
  description: 'Create a Linear initiative',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Initiative name',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Short plain-text summary',
    },
    content: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Full overview in Markdown',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Status: Proposed, Planned, Active, Completed, or Canceled (default: Active)',
    },
    ownerId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID of the initiative owner',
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
      description: 'Target date (YYYY-MM-DD)',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation CreateInitiative($input: InitiativeCreateInput!) {
            initiativeCreate(input: $input) {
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
        input: definedFields({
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
      'initiativeCreate',
      'Initiative creation was not successful'
    )
    return { success: true, output: { initiative: result.initiative } }
  },

  outputs: {
    initiative: {
      type: 'object',
      description: 'The created initiative',
      properties: INITIATIVE_OUTPUT_PROPERTIES,
    },
  },
}
