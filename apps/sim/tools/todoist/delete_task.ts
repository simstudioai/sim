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

export const todoistDeleteTaskTool: ToolConfig<TodoistTaskIdParams, TodoistIdResponse> = {
  id: 'todoist_delete_task',
  name: 'Todoist Delete Task',
  description: 'Delete a task and all of its sub-tasks.',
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
      description: 'ID of the task to delete',
    },
  },
  request: {
    ...TODOIST_ACTION,
    url: (params) => todoistUrl(`/tasks/${todoistId(params.taskId, 'taskId')}`),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { id: String(params?.taskId ?? '').trim() },
  }),
  outputs: {
    id: { type: 'string', description: 'ID of the deleted task' },
  },
}
