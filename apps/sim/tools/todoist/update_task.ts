import type { TodoistTaskResponse, TodoistUpdateTaskParams } from '@/tools/todoist/types'
import {
  mapTask,
  TASK_FIELD_PARAMS,
  TASK_PROPERTIES,
  taskFieldsBody,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_WRITE,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistUpdateTaskTool: ToolConfig<TodoistUpdateTaskParams, TodoistTaskResponse> = {
  id: 'todoist_update_task',
  name: 'Todoist Update Task',
  description:
    "Update a task's name, description, labels, priority, due date, deadline, duration or assignee. Fields left blank keep their value. To move a task, use Move Task.",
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
      description: 'ID of the task to update',
    },
    content: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New task name',
    },
    ...TASK_FIELD_PARAMS,
  },
  request: {
    ...TODOIST_WRITE,
    url: (params) => todoistUrl(`/tasks/${todoistId(params.taskId, 'taskId')}`),
    body: (params) => taskFieldsBody(params),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { task: mapTask(await response.json()) },
  }),
  outputs: {
    task: { type: 'object', description: 'The updated task', properties: TASK_PROPERTIES },
  },
}
