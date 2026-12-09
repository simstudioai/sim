import type {
  LinearResolveCommentParams,
  LinearResolveCommentResponse,
  LinearThreadComment,
} from '@/tools/linear/types'
import { THREAD_COMMENT_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearResolveCommentTool: ToolConfig<
  LinearResolveCommentParams,
  LinearResolveCommentResponse
> = {
  id: 'linear_resolve_comment',
  name: 'Linear Resolve Comment',
  description: 'Resolve a Linear comment thread',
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
    resolvingCommentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the reply that resolves the thread',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation ResolveComment($id: String!, $resolvingCommentId: String) {
            commentResolve(id: $id, resolvingCommentId: $resolvingCommentId) {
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
      variables: {
        id: params.commentId.trim(),
        resolvingCommentId: params.resolvingCommentId?.trim() || undefined,
      },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ comment: LinearThreadComment }>(
      response,
      'commentResolve',
      'Resolving the comment was not successful'
    )
    return { success: true, output: { comment: result.comment } }
  },

  outputs: {
    comment: {
      type: 'object',
      description: 'The resolved root comment',
      properties: THREAD_COMMENT_OUTPUT_PROPERTIES,
    },
  },
}
