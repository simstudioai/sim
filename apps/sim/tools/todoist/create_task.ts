import { filterUndefined } from '@sim/utils/object'
import type { TodoistCreateTaskParams, TodoistTaskResponse } from '@/tools/todoist/types'
import {
  mapTask,
  optionalText,
  TASK_FIELD_PARAMS,
  TASK_PROPERTIES,
  taskFieldsBody,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_WRITE,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistCreateTaskTool: ToolConfig<TodoistCreateTaskParams, TodoistTaskResponse> = {
  id: 'todoist_create_task',
  name: 'Todoist Create Task',
  description:
    'Create a task, in the Inbox unless a project is given, with an optional description, labels, priority, due date, deadline, duration and assignee.',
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
      description: 'Task name. Labels written as @name are added to the task',
    },
    projectId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Project to add the task to. Defaults to the Inbox',
    },
    sectionId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Section to add the task to',
    },
    parentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Parent task, to add this as a sub-task',
    },
    order: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Position of the task in its project or section',
    },
    ...TASK_FIELD_PARAMS,
  },
  request: {
    ...TODOIST_WRITE,
    url: () => todoistUrl('/tasks'),
    body: (params) => ({
      ...taskFieldsBody(params),
      ...filterUndefined({
        project_id: optionalText(params.projectId),
        section_id: optionalText(params.sectionId),
        parent_id: optionalText(params.parentId),
        order: params.order ?? undefined,
      }),
    }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { task: mapTask(await response.json()) },
  }),
  outputs: {
    task: { type: 'object', description: 'The created task', properties: TASK_PROPERTIES },
  },
}
