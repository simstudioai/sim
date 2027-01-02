import type { TodoistIdResponse, TodoistProjectIdParams } from '@/tools/todoist/types'
import {
  TODOIST_ACTION,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistDeleteProjectTool: ToolConfig<TodoistProjectIdParams, TodoistIdResponse> = {
  id: 'todoist_delete_project',
  name: 'Todoist Delete Project',
  description: 'Delete a project with all of its sections and tasks.',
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
      description: 'ID of the project to delete',
    },
  },
  request: {
    ...TODOIST_ACTION,
    url: (params) => todoistUrl(`/projects/${todoistId(params.projectId, 'projectId')}`),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { id: String(params?.projectId ?? '').trim() },
  }),
  outputs: {
    id: { type: 'string', description: 'ID of the deleted project' },
  },
}
