import type { LinearDeleteFavoriteParams, LinearDeleteFavoriteResponse } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearDeleteFavoriteTool: ToolConfig<
  LinearDeleteFavoriteParams,
  LinearDeleteFavoriteResponse
> = {
  id: 'linear_delete_favorite',
  name: 'Linear Delete Favorite',
  description: 'Remove a favorite from the Linear sidebar of the connected user',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    favoriteId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Favorite ID to remove',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation DeleteFavorite($id: String!) {
            favoriteDelete(id: $id) { success }
          }
        `,
      variables: { id: params.favoriteId.trim() },
    }),
  },

  transformResponse: async (response, params) => {
    const result = await readLinearField<{ success: boolean }>(
      response,
      'favoriteDelete',
      'Favorite deletion was not successful'
    )
    return {
      success: true,
      output: { success: result.success, favoriteId: params?.favoriteId.trim() ?? '' },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    favoriteId: { type: 'string', description: 'ID of the removed favorite' },
  },
}
