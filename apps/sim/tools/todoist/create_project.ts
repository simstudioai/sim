import { toBooleanFromInput } from '@sim/utils/coerce'
import { filterUndefined } from '@sim/utils/object'
import type { TodoistCreateProjectParams, TodoistProjectResponse } from '@/tools/todoist/types'
import {
  integerId,
  mapProject,
  optionalText,
  PROJECT_FIELD_PARAMS,
  PROJECT_PROPERTIES,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_WRITE,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistCreateProjectTool: ToolConfig<
  TodoistCreateProjectParams,
  TodoistProjectResponse
> = {
  id: 'todoist_create_project',
  name: 'Todoist Create Project',
  description:
    'Create a personal project, a sub-project under a parent project, or a project in a workspace.',
  version: '1.0.0',
  effect: 'write',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Project name',
    },
    parentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Parent project, to create this as a sub-project',
    },
    workspaceId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Workspace to create the project in, instead of a personal project',
    },
    ...PROJECT_FIELD_PARAMS,
  },
  request: {
    ...TODOIST_WRITE,
    url: () => todoistUrl('/projects'),
    body: (params) =>
      filterUndefined({
        name: params.name,
        description: optionalText(params.description),
        parent_id: optionalText(params.parentId),
        color: optionalText(params.color),
        icon: optionalText(params.icon),
        is_favorite: toBooleanFromInput(params.isFavorite),
        view_style: optionalText(params.viewStyle),
        workspace_id: integerId(params.workspaceId, 'workspaceId'),
      }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { project: mapProject(await response.json()) },
  }),
  outputs: {
    project: {
      type: 'object',
      description: 'The created project',
      properties: PROJECT_PROPERTIES,
    },
  },
}
