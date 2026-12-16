import type {
  LinearAddProjectToInitiativeParams,
  LinearAddProjectToInitiativeResponse,
  LinearInitiativeLink,
} from '@/tools/linear/types'
import { INITIATIVE_LINK_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearAddProjectToInitiativeTool: ToolConfig<
  LinearAddProjectToInitiativeParams,
  LinearAddProjectToInitiativeResponse
> = {
  id: 'linear_add_project_to_initiative',
  name: 'Linear Add Project to Initiative',
  description: 'Add a Linear project to an initiative',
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
      description: 'Initiative ID',
    },
    projectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Project ID to add',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation AddProjectToInitiative($input: InitiativeToProjectCreateInput!) {
            initiativeToProjectCreate(input: $input) {
              success
              initiativeToProject {
                id
                initiative { id name status }
              }
            }
          }
        `,
      variables: {
        input: { initiativeId: params.initiativeId.trim(), projectId: params.projectId.trim() },
      },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ initiativeToProject: LinearInitiativeLink }>(
      response,
      'initiativeToProjectCreate',
      'Adding the project to the initiative was not successful'
    )
    return { success: true, output: { initiativeLink: result.initiativeToProject } }
  },

  outputs: {
    initiativeLink: {
      type: 'object',
      description: 'The link between the project and the initiative',
      properties: INITIATIVE_LINK_OUTPUT_PROPERTIES,
    },
  },
}
