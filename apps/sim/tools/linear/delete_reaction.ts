import type { LinearDeleteReactionParams, LinearDeleteReactionResponse } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearDeleteReactionTool: ToolConfig<
  LinearDeleteReactionParams,
  LinearDeleteReactionResponse
> = {
  id: 'linear_delete_reaction',
  name: 'Linear Delete Reaction',
  description: 'Remove an emoji reaction in Linear',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    reactionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Reaction ID to remove',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation DeleteReaction($id: String!) {
            reactionDelete(id: $id) { success }
          }
        `,
      variables: { id: params.reactionId.trim() },
    }),
  },

  transformResponse: async (response, params) => {
    const result = await readLinearField<{ success: boolean }>(
      response,
      'reactionDelete',
      'Reaction deletion was not successful'
    )
    return {
      success: true,
      output: { success: result.success, reactionId: params?.reactionId.trim() ?? '' },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    reactionId: { type: 'string', description: 'ID of the removed reaction' },
  },
}
