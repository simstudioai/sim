import { filterUndefined } from '@sim/utils/object'
import type { TodoistCommentResponse, TodoistCreateCommentParams } from '@/tools/todoist/types'
import {
  COMMENT_PROPERTIES,
  mapComment,
  optionalText,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_WRITE,
  todoistUrl,
  userIdList,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistCreateCommentTool: ToolConfig<
  TodoistCreateCommentParams,
  TodoistCommentResponse
> = {
  id: 'todoist_create_comment',
  name: 'Todoist Create Comment',
  description: 'Add a comment to a task or a project. Give exactly one of taskId or projectId.',
  version: '1.0.0',
  effect: 'write',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    content: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comment text (Markdown)',
    },
    taskId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the task to comment on. Give this or projectId',
    },
    projectId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the project to comment on. Give this or taskId',
    },
    uidsToNotify: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: 'IDs of users to notify about the comment, as an array or comma-separated',
      items: { type: 'string' },
    },
  },
  request: {
    ...TODOIST_WRITE,
    url: () => todoistUrl('/comments'),
    body: (params) =>
      filterUndefined({
        content: params.content,
        task_id: optionalText(params.taskId),
        project_id: optionalText(params.projectId),
        uids_to_notify: userIdList(params.uidsToNotify, 'uidsToNotify'),
      }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { comment: mapComment(await response.json()) },
  }),
  outputs: {
    comment: {
      type: 'object',
      description: 'The created comment',
      properties: COMMENT_PROPERTIES,
    },
  },
}
