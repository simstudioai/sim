import type {
  LinearStatusUpdate,
  LinearUpdateProjectUpdateParams,
  LinearUpdateProjectUpdateResponse,
} from '@/tools/linear/types'
import { STATUS_UPDATE_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { definedUpdateFields, linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearUpdateProjectUpdateTool: ToolConfig<
  LinearUpdateProjectUpdateParams,
  LinearUpdateProjectUpdateResponse
> = {
  id: 'linear_update_project_update',
  name: 'Linear Update Project Update',
  description: 'Edit the message or health of a posted Linear project update',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    projectUpdateId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Project update ID to edit',
    },
    body: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New message in Markdown',
    },
    health: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New health: onTrack, atRisk, or offTrack',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation UpdateProjectUpdate($id: String!, $input: ProjectUpdateUpdateInput!) {
            projectUpdateUpdate(id: $id, input: $input) {
              success
              projectUpdate {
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
        id: params.projectUpdateId.trim(),
        input: definedUpdateFields({ body: params.body, health: params.health }),
      },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ projectUpdate: LinearStatusUpdate }>(
      response,
      'projectUpdateUpdate',
      'Editing the project update was not successful'
    )
    return { success: true, output: { update: result.projectUpdate } }
  },

  outputs: {
    update: {
      type: 'object',
      description: 'The edited project update',
      properties: STATUS_UPDATE_OUTPUT_PROPERTIES,
    },
  },
}
