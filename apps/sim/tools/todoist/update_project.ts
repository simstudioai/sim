import { toBooleanFromInput } from '@sim/utils/coerce'
import { filterUndefined } from '@sim/utils/object'
import type { TodoistProjectResponse, TodoistUpdateProjectParams } from '@/tools/todoist/types'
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
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistUpdateProjectTool: ToolConfig<
  TodoistUpdateProjectParams,
  TodoistProjectResponse
> = {
  id: 'todoist_update_project',
  name: 'Todoist Update Project',
  description:
    'Rename a project or change its description, color, icon, favorite status or view style, or move a workspace project into a folder. Fields left blank keep their value.',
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
      description: 'ID of the project to update',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New project name',
    },
    folderId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Folder to move the project into (workspace projects only)',
    },
    ...PROJECT_FIELD_PARAMS,
  },
  request: {
    ...TODOIST_WRITE,
    url: (params) => todoistUrl(`/projects/${todoistId(params.projectId, 'projectId')}`),
    body: (params) =>
      filterUndefined({
        name: optionalText(params.name),
        description: optionalText(params.description),
        color: optionalText(params.color),
        icon: optionalText(params.icon),
        is_favorite: toBooleanFromInput(params.isFavorite),
        view_style: optionalText(params.viewStyle),
        folder_id: integerId(params.folderId, 'folderId'),
      }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { project: mapProject(await response.json()) },
  }),
  outputs: {
    project: {
      type: 'object',
      description: 'The updated project',
      properties: PROJECT_PROPERTIES,
    },
  },
}
