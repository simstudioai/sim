import { filterUndefined } from '@sim/utils/object'
import type { TodoistSectionResponse, TodoistUpdateSectionParams } from '@/tools/todoist/types'
import {
  mapSection,
  optionalText,
  SECTION_PROPERTIES,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_WRITE,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistUpdateSectionTool: ToolConfig<
  TodoistUpdateSectionParams,
  TodoistSectionResponse
> = {
  id: 'todoist_update_section',
  name: 'Todoist Update Section',
  description: 'Rename a section or change its description. Fields left blank keep their value.',
  version: '1.0.0',
  effect: 'write',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    sectionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the section to update',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New section name',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New section description',
    },
  },
  request: {
    ...TODOIST_WRITE,
    url: (params) => todoistUrl(`/sections/${todoistId(params.sectionId, 'sectionId')}`),
    body: (params) =>
      filterUndefined({
        name: optionalText(params.name),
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
      description: 'The updated section',
      properties: SECTION_PROPERTIES,
    },
  },
}
