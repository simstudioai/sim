import type { TodoistSectionIdParams, TodoistSectionResponse } from '@/tools/todoist/types'
import {
  mapSection,
  SECTION_PROPERTIES,
  TODOIST_ACTION,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistUnarchiveSectionTool: ToolConfig<
  TodoistSectionIdParams,
  TodoistSectionResponse
> = {
  id: 'todoist_unarchive_section',
  name: 'Todoist Unarchive Section',
  description: 'Make an archived section active again.',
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
      description: 'ID of the archived section',
    },
  },
  request: {
    ...TODOIST_ACTION,
    url: (params) => todoistUrl(`/sections/${todoistId(params.sectionId, 'sectionId')}/unarchive`),
    method: 'POST',
  },
  transformResponse: async (response) => ({
    success: true,
    output: { section: mapSection(await response.json()) },
  }),
  outputs: {
    section: {
      type: 'object',
      description: 'The unarchived section',
      properties: SECTION_PROPERTIES,
    },
  },
}
