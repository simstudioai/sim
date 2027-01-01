import type { TodoistCommentIdParams, TodoistCommentResponse } from '@/tools/todoist/types'
import {
  COMMENT_PROPERTIES,
  mapComment,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_READ,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistGetCommentTool: ToolConfig<TodoistCommentIdParams, TodoistCommentResponse> = {
  id: 'todoist_get_comment',
  name: 'Todoist Get Comment',
  description: 'Get a comment by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    commentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the comment',
    },
  },
  request: {
    ...TODOIST_READ,
    url: (params) => todoistUrl(`/comments/${todoistId(params.commentId, 'commentId')}`),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { comment: mapComment(await response.json()) },
  }),
  outputs: {
    comment: { type: 'object', description: 'The comment', properties: COMMENT_PROPERTIES },
  },
}
