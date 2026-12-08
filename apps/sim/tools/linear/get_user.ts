import type {
  LinearGetUserParams,
  LinearGetUserResponse,
  LinearUserDetail,
} from '@/tools/linear/types'
import { USER_DETAIL_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearGetUserTool: ToolConfig<LinearGetUserParams, LinearGetUserResponse> = {
  id: 'linear_get_user',
  name: 'Linear Get User',
  description: 'Get a Linear user by ID',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User ID. Use Get Viewer for the connected user',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          query GetUser($id: String!) {
            user(id: $id) {
              id
              name
              email
              displayName
              active
              admin
              guest
              title
              timezone
              avatarUrl
              url
            }
          }
        `,
      variables: { id: params.userId.trim() },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<LinearUserDetail>(response, 'user', 'User not found')
    return { success: true, output: { user: result } }
  },

  outputs: {
    user: { type: 'object', description: 'The user', properties: USER_DETAIL_OUTPUT_PROPERTIES },
  },
}
