import type { TodoistSectionIdParams, TodoistSectionResponse } from '@/tools/todoist/types'
import {
  mapSection,
  SECTION_PROPERTIES,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_READ,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistGetSectionTool: ToolConfig<TodoistSectionIdParams, TodoistSectionResponse> = {
  id: 'todoist_get_section',
  name: 'Todoist Get Section',
  description: 'Get a section by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    sectionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the section',
    },
  },
  request: {
    ...TODOIST_READ,
    url: (params) => todoistUrl(`/sections/${todoistId(params.sectionId, 'sectionId')}`),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { section: mapSection(await response.json()) },
  }),
  outputs: {
    section: { type: 'object', description: 'The section', properties: SECTION_PROPERTIES },
  },
}
