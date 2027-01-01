import type { TodoistListSectionsParams, TodoistSectionListResponse } from '@/tools/todoist/types'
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

export const todoistListSectionsTool: ToolConfig<
  TodoistListSectionsParams,
  TodoistSectionListResponse
> = {
  id: 'todoist_list_sections',
  name: 'Todoist List Sections',
  description:
    'List active sections, in all projects or only one project or workspace. Returns one page; pass nextCursor back as cursor for the next.',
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
      todoistUrl('/sections', {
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
      description: 'Active sections on this page',
      items: { type: 'object', properties: SECTION_PROPERTIES },
    },
    nextCursor: NEXT_CURSOR_OUTPUT,
  },
}
