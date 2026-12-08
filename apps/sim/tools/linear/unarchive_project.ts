import type {
  LinearUnarchiveProjectParams,
  LinearUnarchiveProjectResponse,
} from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearUnarchiveProjectTool: ToolConfig<
  LinearUnarchiveProjectParams,
  LinearUnarchiveProjectResponse
> = {
  id: 'linear_unarchive_project',
  name: 'Linear Unarchive Project',
  description: 'Restore an archived or trashed Linear project',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    projectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Project ID to restore',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation UnarchiveProject($id: String!) {
            projectUnarchive(id: $id) { success }
          }
        `,
      variables: { id: params.projectId.trim() },
    }),
  },

  transformResponse: async (response, params) => {
    const result = await readLinearField<{ success: boolean }>(
      response,
      'projectUnarchive',
      'Project restoration was not successful'
    )
    return {
      success: true,
      output: { success: result.success, projectId: params?.projectId.trim() ?? '' },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    projectId: { type: 'string', description: 'ID of the restored project' },
  },
}
