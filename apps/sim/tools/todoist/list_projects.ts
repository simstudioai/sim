import type { TodoistListProjectsParams, TodoistProjectListResponse } from '@/tools/todoist/types'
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

export const todoistListProjectsTool: ToolConfig<
  TodoistListProjectsParams,
  TodoistProjectListResponse
> = {
  id: 'todoist_list_projects',
  name: 'Todoist List Projects',
  description:
    'List active projects, optionally only those in a folder or workspace. Returns one page; pass nextCursor back as cursor for the next.',
  version: '1.0.0',
  effect: 'read',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    folderId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only projects in this folder. Takes precedence over workspaceId',
    },
    workspaceId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only projects in this workspace',
    },
    ...TODOIST_PAGE_PARAMS,
  },
  request: {
    ...TODOIST_READ,
    url: (params) =>
      todoistUrl('/projects', {
        folder_id: params.folderId,
        workspace_id: params.workspaceId,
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
      description: 'Active projects on this page',
      items: { type: 'object', properties: PROJECT_PROPERTIES },
    },
    nextCursor: NEXT_CURSOR_OUTPUT,
  },
}
