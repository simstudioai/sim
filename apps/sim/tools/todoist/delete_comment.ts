import type { TodoistCommentIdParams, TodoistIdResponse } from '@/tools/todoist/types'
import {
  TODOIST_ACTION,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistDeleteCommentTool: ToolConfig<TodoistCommentIdParams, TodoistIdResponse> = {
  id: 'todoist_delete_comment',
  name: 'Todoist Delete Comment',
  description: 'Delete a comment.',
  version: '1.0.0',
  effect: 'write',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    commentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the comment to delete',
    },
  },
  request: {
    ...TODOIST_ACTION,
    url: (params) => todoistUrl(`/comments/${todoistId(params.commentId, 'commentId')}`),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { id: String(params?.commentId ?? '').trim() },
  }),
  outputs: {
    id: { type: 'string', description: 'ID of the deleted comment' },
  },
}
