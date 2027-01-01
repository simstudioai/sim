import type { TodoistListTasksParams, TodoistTaskListResponse } from '@/tools/todoist/types'
import {
  mapTask,
  NEXT_CURSOR_OUTPUT,
  readPage,
  TASK_PROPERTIES,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_PAGE_PARAMS,
  TODOIST_READ,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistListTasksTool: ToolConfig<TodoistListTasksParams, TodoistTaskListResponse> = {
  id: 'todoist_list_tasks',
  name: 'Todoist List Tasks',
  description:
    'List active tasks, optionally narrowed to a project, section, parent task, label or set of task IDs. Returns one page; pass nextCursor back as cursor for the next.',
  version: '1.0.0',
  effect: 'read',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    projectId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only tasks in this project',
    },
    sectionId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only tasks in this section',
    },
    parentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only sub-tasks of this task',
    },
    label: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only tasks with this label name',
    },
    ids: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated task IDs to fetch',
    },
    ...TODOIST_PAGE_PARAMS,
  },
  request: {
    ...TODOIST_READ,
    url: (params) =>
      todoistUrl('/tasks', {
        project_id: params.projectId,
        section_id: params.sectionId,
        parent_id: params.parentId,
        label: params.label,
        ids: params.ids,
        cursor: params.cursor,
        limit: params.limit,
      }),
  },
  transformResponse: async (response) => {
    const { results, nextCursor } = await readPage(response)
    return { success: true, output: { tasks: results.map(mapTask), nextCursor } }
  },
  outputs: {
    tasks: {
      type: 'array',
      description: 'Active tasks on this page',
      items: { type: 'object', properties: TASK_PROPERTIES },
    },
    nextCursor: NEXT_CURSOR_OUTPUT,
  },
}
