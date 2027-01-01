import type { TodoistFilterTasksParams, TodoistTaskListResponse } from '@/tools/todoist/types'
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

export const todoistFilterTasksTool: ToolConfig<TodoistFilterTasksParams, TodoistTaskListResponse> =
  {
    id: 'todoist_filter_tasks',
    name: 'Todoist Filter Tasks',
    description:
      'Find tasks with a Todoist filter query, such as "today | overdue" or "#Work & p1". Searches only projects the user has joined. Returns one page; pass nextCursor back as cursor for the next.',
    version: '1.0.0',
    effect: 'read',
    oauth: TODOIST_OAUTH,
    errorExtractor: TODOIST_ERROR_EXTRACTOR,
    params: {
      ...TODOIST_AUTH_PARAMS,
      query: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description:
          'Todoist filter query, such as "today | overdue", "@waiting" or "#Work & p1". Several filters joined with a comma are not supported',
      },
      lang: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Language the query is written in, such as en or de, when it is not English',
      },
      projectId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Only matching tasks in this project (not its sub-projects)',
      },
      sectionId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Only matching tasks in this section',
      },
      parentId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Only matching direct sub-tasks of this task',
      },
      ...TODOIST_PAGE_PARAMS,
    },
    request: {
      ...TODOIST_READ,
      url: (params) =>
        todoistUrl('/tasks/filter', {
          query: params.query,
          lang: params.lang,
          project_id: params.projectId,
          section_id: params.sectionId,
          parent_id: params.parentId,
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
        description: 'Tasks matching the filter on this page',
        items: { type: 'object', properties: TASK_PROPERTIES },
      },
      nextCursor: NEXT_CURSOR_OUTPUT,
    },
  }
