import { filterUndefined } from '@sim/utils/object'
import type { TodoistCreateSectionParams, TodoistSectionResponse } from '@/tools/todoist/types'
import {
  mapSection,
  optionalText,
  SECTION_PROPERTIES,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_WRITE,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistCreateSectionTool: ToolConfig<
  TodoistCreateSectionParams,
  TodoistSectionResponse
> = {
  id: 'todoist_create_section',
  name: 'Todoist Create Section',
  description: 'Add a section to the bottom of a project.',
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
      description: 'Section name',
    },
    projectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the project to add the section to',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Section description',
    },
  },
  request: {
    ...TODOIST_WRITE,
    url: () => todoistUrl('/sections'),
    body: (params) =>
      filterUndefined({
        name: params.name,
        project_id: optionalText(params.projectId),
        description: optionalText(params.description),
      }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { section: mapSection(await response.json()) },
  }),
  outputs: {
    section: {
      type: 'object',
      description: 'The created section',
      properties: SECTION_PROPERTIES,
    },
  },
}
