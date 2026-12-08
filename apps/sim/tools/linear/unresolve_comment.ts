import type {
  LinearThreadComment,
  LinearUnresolveCommentParams,
  LinearUnresolveCommentResponse,
} from '@/tools/linear/types'
import { THREAD_COMMENT_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearUnresolveCommentTool: ToolConfig<
  LinearUnresolveCommentParams,
  LinearUnresolveCommentResponse
> = {
  id: 'linear_unresolve_comment',
  name: 'Linear Unresolve Comment',
  description: 'Reopen a resolved Linear comment thread',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    commentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the root comment of the thread',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation UnresolveComment($id: String!) {
            commentUnresolve(id: $id) {
              success
              comment {
                id
                body
                url
                parentId
                createdAt
                updatedAt
                resolvedAt
                user { id name email }
                resolvingUser { id name email }
                issue { id title }
              }
            }
          }
        `,
      variables: { id: params.commentId.trim() },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ comment: LinearThreadComment }>(
      response,
      'commentUnresolve',
      'Reopening the comment was not successful'
    )
    return { success: true, output: { comment: result.comment } }
  },

  outputs: {
    comment: {
      type: 'object',
      description: 'The reopened root comment',
      properties: THREAD_COMMENT_OUTPUT_PROPERTIES,
    },
  },
}
