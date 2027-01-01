import { isRecordLike } from '@sim/utils/object'
import type {
  TodoistUpdateCommentParams,
  TodoistUpdateCommentResponse,
} from '@/tools/todoist/types'
import {
  COMMENT_PROPERTIES,
  mapComment,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_WRITE,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistUpdateCommentTool: ToolConfig<
  TodoistUpdateCommentParams,
  TodoistUpdateCommentResponse
> = {
  id: 'todoist_update_comment',
  name: 'Todoist Update Comment',
  description: 'Replace the text of a comment.',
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
      description: 'ID of the comment to update',
    },
    content: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'New comment text (Markdown)',
    },
  },
  request: {
    ...TODOIST_WRITE,
    url: (params) => todoistUrl(`/comments/${todoistId(params.commentId, 'commentId')}`),
    body: (params) => ({ content: params.content }),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { comment: isRecordLike(data) ? mapComment(data) : null } }
  },
  outputs: {
    comment: {
      type: 'object',
      description: 'The updated comment, or null when Todoist made no change',
      nullable: true,
      properties: COMMENT_PROPERTIES,
    },
  },
}
