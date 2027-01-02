import type { TodoistProjectIdParams, TodoistProjectResponse } from '@/tools/todoist/types'
import {
  mapProject,
  PROJECT_PROPERTIES,
  TODOIST_ACTION,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistArchiveProjectTool: ToolConfig<TodoistProjectIdParams, TodoistProjectResponse> =
  {
    id: 'todoist_archive_project',
    name: 'Todoist Archive Project',
    description:
      'Archive a project. A personal project is archived only for the user; a workspace project is archived for everyone in the workspace.',
    version: '1.0.0',
    effect: 'write',
    oauth: TODOIST_OAUTH,
    errorExtractor: TODOIST_ERROR_EXTRACTOR,
    params: {
      ...TODOIST_AUTH_PARAMS,
      projectId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'ID of the project to archive',
      },
    },
    request: {
      ...TODOIST_ACTION,
      url: (params) => todoistUrl(`/projects/${todoistId(params.projectId, 'projectId')}/archive`),
      method: 'POST',
    },
    transformResponse: async (response) => ({
      success: true,
      output: { project: mapProject(await response.json()) },
    }),
    outputs: {
      project: {
        type: 'object',
        description: 'The archived project',
        properties: PROJECT_PROPERTIES,
      },
    },
  }
