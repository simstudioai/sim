import type { TodoistIdResponse, TodoistTaskIdParams } from '@/tools/todoist/types'
import {
  TODOIST_ACTION,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistCloseTaskTool: ToolConfig<TodoistTaskIdParams, TodoistIdResponse> = {
  id: 'todoist_close_task',
  name: 'Todoist Close Task',
  description:
    'Complete a task. A recurring task moves to its next date instead; a regular task and its sub-tasks move to history.',
  version: '1.0.0',
  effect: 'write',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    taskId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the task to complete',
    },
  },
  request: {
    ...TODOIST_ACTION,
    url: (params) => todoistUrl(`/tasks/${todoistId(params.taskId, 'taskId')}/close`),
    method: 'POST',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { id: String(params?.taskId ?? '').trim() },
  }),
  outputs: {
    id: { type: 'string', description: 'ID of the completed task' },
  },
}
