import type { TodoistPageOnlyParams, TodoistProjectListResponse } from '@/tools/todoist/types'
import {
  mapProject,
  NEXT_CURSOR_OUTPUT,
  PROJECT_PROPERTIES,
  readPage,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_PAGE_PARAMS,
  TODOIST_READ,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistListArchivedProjectsTool: ToolConfig<
  TodoistPageOnlyParams,
  TodoistProjectListResponse
> = {
  id: 'todoist_list_archived_projects',
  name: 'Todoist List Archived Projects',
  description:
    "List the user's archived projects. Returns one page; pass nextCursor back as cursor for the next.",
  version: '1.0.0',
  effect: 'read',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    ...TODOIST_PAGE_PARAMS,
  },
  request: {
    ...TODOIST_READ,
    url: (params) =>
      todoistUrl('/projects/archived', {
        cursor: params.cursor,
        limit: params.limit,
      }),
  },
  transformResponse: async (response) => {
    const { results, nextCursor } = await readPage(response)
    return { success: true, output: { projects: results.map(mapProject), nextCursor } }
  },
  outputs: {
    projects: {
      type: 'array',
      description: 'Archived projects on this page',
      items: { type: 'object', properties: PROJECT_PROPERTIES },
    },
    nextCursor: NEXT_CURSOR_OUTPUT,
  },
}
