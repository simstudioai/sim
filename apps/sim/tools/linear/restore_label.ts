import type { LinearRestoreLabelParams, LinearRestoreLabelResponse } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearRestoreLabelTool: ToolConfig<
  LinearRestoreLabelParams,
  LinearRestoreLabelResponse
> = {
  id: 'linear_restore_label',
  name: 'Linear Restore Label',
  description: 'Make an archived Linear issue label available again',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    labelId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Label ID to restore',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation RestoreLabel($id: String!) {
            issueLabelRestore(id: $id) { success }
          }
        `,
      variables: { id: params.labelId.trim() },
    }),
  },

  transformResponse: async (response, params) => {
    const result = await readLinearField<{ success: boolean }>(
      response,
      'issueLabelRestore',
      'Label restoration was not successful'
    )
    return {
      success: true,
      output: { success: result.success, labelId: params?.labelId.trim() ?? '' },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    labelId: { type: 'string', description: 'ID of the restored label' },
  },
}
