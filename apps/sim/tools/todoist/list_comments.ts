import type { TodoistCommentListResponse, TodoistListCommentsParams } from '@/tools/todoist/types'
import {
  COMMENT_PROPERTIES,
  mapComment,
  NEXT_CURSOR_OUTPUT,
  optionalText,
  readPage,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_PAGE_PARAMS,
  TODOIST_READ,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistListCommentsTool: ToolConfig<
  TodoistListCommentsParams,
  TodoistCommentListResponse
> = {
  id: 'todoist_list_comments',
  name: 'Todoist List Comments',
  description:
    'List the comments on a task or a project. Give exactly one of taskId or projectId. Returns one page; pass nextCursor back as cursor for the next.',
  version: '1.0.0',
  effect: 'read',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    taskId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the task whose comments to list. Give this or projectId',
    },
    projectId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the project whose comments to list. Give this or taskId',
    },
    ...TODOIST_PAGE_PARAMS,
  },
  request: {
    ...TODOIST_READ,
    url: (params) => {
      if (Boolean(optionalText(params.taskId)) === Boolean(optionalText(params.projectId))) {
        throw new Error('Give exactly one of taskId or projectId')
      }
      return todoistUrl('/comments', {
        task_id: params.taskId,
        project_id: params.projectId,
        cursor: params.cursor,
        limit: params.limit,
      })
    },
  },
  transformResponse: async (response) => {
    const { results, nextCursor } = await readPage(response)
    return { success: true, output: { comments: results.map(mapComment), nextCursor } }
  },
  outputs: {
    comments: {
      type: 'array',
      description: 'Comments on this page',
      items: { type: 'object', properties: COMMENT_PROPERTIES },
    },
    nextCursor: NEXT_CURSOR_OUTPUT,
  },
}
