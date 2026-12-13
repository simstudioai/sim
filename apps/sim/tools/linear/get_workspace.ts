import type {
  LinearGetWorkspaceParams,
  LinearGetWorkspaceResponse,
  LinearWorkspace,
} from '@/tools/linear/types'
import { WORKSPACE_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearGetWorkspaceTool: ToolConfig<
  LinearGetWorkspaceParams,
  LinearGetWorkspaceResponse
> = {
  id: 'linear_get_workspace',
  name: 'Linear Get Workspace',
  description: 'Get the Linear workspace the connected account belongs to',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {},

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: () => ({
      query: `
          query GetWorkspace {
            organization {
              id
              name
              urlKey
              logoUrl
              userCount
              createdIssueCount
              createdAt
            }
          }
        `,
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<LinearWorkspace>(
      response,
      'organization',
      'Failed to fetch the workspace'
    )
    return { success: true, output: { workspace: result } }
  },

  outputs: {
    workspace: {
      type: 'object',
      description: 'The workspace',
      properties: WORKSPACE_OUTPUT_PROPERTIES,
    },
  },
}
