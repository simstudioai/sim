import type { TodoistTaskIdParams, TodoistTaskResponse } from '@/tools/todoist/types'
import {
  mapTask,
  TASK_PROPERTIES,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_READ,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistGetTaskTool: ToolConfig<TodoistTaskIdParams, TodoistTaskResponse> = {
  id: 'todoist_get_task',
  name: 'Todoist Get Task',
  description: 'Get an active (not completed) task by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    taskId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the task',
    },
  },
  request: {
    ...TODOIST_READ,
    url: (params) => todoistUrl(`/tasks/${todoistId(params.taskId, 'taskId')}`),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { task: mapTask(await response.json()) },
  }),
  outputs: {
    task: { type: 'object', description: 'The task', properties: TASK_PROPERTIES },
  },
}
