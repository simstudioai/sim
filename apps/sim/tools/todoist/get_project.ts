import type { TodoistProjectIdParams, TodoistProjectResponse } from '@/tools/todoist/types'
import {
  mapProject,
  PROJECT_PROPERTIES,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_READ,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistGetProjectTool: ToolConfig<TodoistProjectIdParams, TodoistProjectResponse> = {
  id: 'todoist_get_project',
  name: 'Todoist Get Project',
  description: 'Get a project by ID.',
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
  },
  request: {
    ...TODOIST_READ,
    url: (params) => todoistUrl(`/projects/${todoistId(params.projectId, 'projectId')}`),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { project: mapProject(await response.json()) },
  }),
  outputs: {
    project: { type: 'object', description: 'The project', properties: PROJECT_PROPERTIES },
  },
}
