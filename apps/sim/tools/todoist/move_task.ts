import { filterUndefined } from '@sim/utils/object'
import type { TodoistMoveTaskParams, TodoistTaskResponse } from '@/tools/todoist/types'
import {
  mapTask,
  optionalText,
  TASK_PROPERTIES,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_WRITE,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistMoveTaskTool: ToolConfig<TodoistMoveTaskParams, TodoistTaskResponse> = {
  id: 'todoist_move_task',
  name: 'Todoist Move Task',
  description:
    'Move a task to another project, section or parent task. Give exactly one destination.',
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
      description: 'ID of the task to move',
    },
    projectId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Project to move the task to',
    },
    sectionId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Section to move the task to',
    },
    parentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Task to move this task under, as a sub-task',
    },
  },
  request: {
    ...TODOIST_WRITE,
    url: (params) => todoistUrl(`/tasks/${todoistId(params.taskId, 'taskId')}/move`),
    body: (params) => {
      const destination = filterUndefined({
        project_id: optionalText(params.projectId),
        section_id: optionalText(params.sectionId),
        parent_id: optionalText(params.parentId),
      })
      if (Object.keys(destination).length !== 1) {
        throw new Error('Give exactly one of projectId, sectionId or parentId')
      }
      return destination
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { task: mapTask(await response.json()) },
  }),
  outputs: {
    task: { type: 'object', description: 'The moved task', properties: TASK_PROPERTIES },
  },
}
