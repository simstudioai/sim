import type { TodoistSearchSectionsParams, TodoistSectionListResponse } from '@/tools/todoist/types'
import {
  mapSection,
  NEXT_CURSOR_OUTPUT,
  readPage,
  SECTION_PROPERTIES,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_PAGE_PARAMS,
  TODOIST_READ,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistSearchSectionsTool: ToolConfig<
  TodoistSearchSectionsParams,
  TodoistSectionListResponse
> = {
  id: 'todoist_search_sections',
  name: 'Todoist Search Sections',
  description:
    'Find active sections by name, case-insensitively, in all projects or only one project or workspace. Use * as a wildcard. Returns one page; pass nextCursor back as cursor for the next.',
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
        'Text to match section names against. Matched literally unless it has * as a wildcard',
    },
    projectId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only sections in this project. Takes precedence over workspaceId',
    },
    workspaceId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Only sections in this workspace's projects the user has joined",
    },
    ...TODOIST_PAGE_PARAMS,
  },
  request: {
    ...TODOIST_READ,
    url: (params) =>
      todoistUrl('/sections/search', {
        query: params.query,
        project_id: params.projectId,
        workspace_id: params.workspaceId,
        cursor: params.cursor,
        limit: params.limit,
      }),
  },
  transformResponse: async (response) => {
    const { results, nextCursor } = await readPage(response)
    return { success: true, output: { sections: results.map(mapSection), nextCursor } }
  },
  outputs: {
    sections: {
      type: 'array',
      description: 'Matching sections on this page',
      items: { type: 'object', properties: SECTION_PROPERTIES },
    },
    nextCursor: NEXT_CURSOR_OUTPUT,
  },
}
