import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  TodoistListCompletedTasksParams,
  TodoistTaskListResponse,
} from '@/tools/todoist/types'
import {
  mapTask,
  NEXT_CURSOR_OUTPUT,
  TASK_PROPERTIES,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_PAGE_PARAMS,
  TODOIST_READ,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

/** The two documented ways to bound completed tasks by date. */
function completedPath(by: string | undefined): string {
  const value = (by ?? '').trim() || 'completion_date'
  if (value !== 'completion_date' && value !== 'due_date') {
    throw new Error('by must be completion_date or due_date')
  }
  return `/tasks/completed/by_${value}`
}

export const todoistListCompletedTasksTool: ToolConfig<
  TodoistListCompletedTasksParams,
  TodoistTaskListResponse
> = {
  id: 'todoist_list_completed_tasks',
  name: 'Todoist List Completed Tasks',
  description:
    'List completed tasks in a date range, by completion date (up to 3 months) or by due date (up to 6 weeks), optionally narrowed to a workspace, project, section, parent task or filter query. Returns one page; pass nextCursor back as cursor for the next.',
  version: '1.0.0',
  effect: 'read',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    since: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Start of the range (inclusive), such as 2026-01-01T00:00:00Z',
    },
    until: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'End of the range (exclusive), such as 2026-02-01T00:00:00Z',
    },
    by: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'completion_date (range of up to 3 months) or due_date (range of up to 6 weeks). Defaults to completion_date',
    },
    workspaceId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only tasks in projects of this workspace',
    },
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
    filterQuery: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Todoist filter query the tasks must match, such as "#Work & @email"',
    },
    filterLang: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Language the filter query is written in, such as en or de',
    },
    ...TODOIST_PAGE_PARAMS,
  },
  request: {
    ...TODOIST_READ,
    url: (params) =>
      todoistUrl(completedPath(params.by), {
        since: params.since,
        until: params.until,
        workspace_id: params.workspaceId,
        project_id: params.projectId,
        section_id: params.sectionId,
        parent_id: params.parentId,
        filter_query: params.filterQuery,
        filter_lang: params.filterLang,
        cursor: params.cursor,
        limit: params.limit,
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        tasks: toArray(data.items).map(mapTask),
        nextCursor: toStringOrNull(data.next_cursor),
      },
    }
  },
  outputs: {
    tasks: {
      type: 'array',
      description: 'Completed tasks on this page',
      items: { type: 'object', properties: TASK_PROPERTIES },
    },
    nextCursor: NEXT_CURSOR_OUTPUT,
  },
}
