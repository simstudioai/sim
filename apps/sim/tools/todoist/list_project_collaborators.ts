import type {
  TodoistCollaboratorListResponse,
  TodoistListCollaboratorsParams,
} from '@/tools/todoist/types'
import {
  COLLABORATOR_PROPERTIES,
  mapCollaborator,
  NEXT_CURSOR_OUTPUT,
  readPage,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_PAGE_PARAMS,
  TODOIST_READ,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistListProjectCollaboratorsTool: ToolConfig<
  TodoistListCollaboratorsParams,
  TodoistCollaboratorListResponse
> = {
  id: 'todoist_list_project_collaborators',
  name: 'Todoist List Project Collaborators',
  description:
    'List the people a project is shared with, to find user IDs for assigning tasks. Returns one page; pass nextCursor back as cursor for the next.',
  version: '1.0.0',
  effect: 'read',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    projectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the project',
    },
    ...TODOIST_PAGE_PARAMS,
  },
  request: {
    ...TODOIST_READ,
    url: (params) =>
      todoistUrl(`/projects/${todoistId(params.projectId, 'projectId')}/collaborators`, {
        cursor: params.cursor,
        limit: params.limit,
      }),
  },
  transformResponse: async (response) => {
    const { results, nextCursor } = await readPage(response)
    return { success: true, output: { collaborators: results.map(mapCollaborator), nextCursor } }
  },
  outputs: {
    collaborators: {
      type: 'array',
      description: 'Collaborators on this page',
      items: { type: 'object', properties: COLLABORATOR_PROPERTIES },
    },
    nextCursor: NEXT_CURSOR_OUTPUT,
  },
}
