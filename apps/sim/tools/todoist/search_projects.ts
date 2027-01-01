import type { TodoistProjectListResponse, TodoistSearchParams } from '@/tools/todoist/types'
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

export const todoistSearchProjectsTool: ToolConfig<
  TodoistSearchParams,
  TodoistProjectListResponse
> = {
  id: 'todoist_search_projects',
  name: 'Todoist Search Projects',
  description:
    'Find active projects by name, case-insensitively. Use * as a wildcard. Returns one page; pass nextCursor back as cursor for the next.',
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
        'Text to match project names against. Matched literally unless it has * as a wildcard',
    },
    ...TODOIST_PAGE_PARAMS,
  },
  request: {
    ...TODOIST_READ,
    url: (params) =>
      todoistUrl('/projects/search', {
        query: params.query,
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
      description: 'Matching projects on this page',
      items: { type: 'object', properties: PROJECT_PROPERTIES },
    },
    nextCursor: NEXT_CURSOR_OUTPUT,
  },
}
