import type {
  LinearRemoveProjectFromInitiativeParams,
  LinearRemoveProjectFromInitiativeResponse,
} from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearRemoveProjectFromInitiativeTool: ToolConfig<
  LinearRemoveProjectFromInitiativeParams,
  LinearRemoveProjectFromInitiativeResponse
> = {
  id: 'linear_remove_project_from_initiative',
  name: 'Linear Remove Project from Initiative',
  description: 'Remove a Linear project from an initiative. Neither is deleted.',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    initiativeLinkId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Link ID, from List Project Initiatives or Add Project to Initiative',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation RemoveProjectFromInitiative($id: String!) {
            initiativeToProjectDelete(id: $id) { success }
          }
        `,
      variables: { id: params.initiativeLinkId.trim() },
    }),
  },

  transformResponse: async (response, params) => {
    const result = await readLinearField<{ success: boolean }>(
      response,
      'initiativeToProjectDelete',
      'Removing the project from the initiative was not successful'
    )
    return {
      success: true,
      output: { success: result.success, initiativeLinkId: params?.initiativeLinkId.trim() ?? '' },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    initiativeLinkId: { type: 'string', description: 'ID of the removed link' },
  },
}
