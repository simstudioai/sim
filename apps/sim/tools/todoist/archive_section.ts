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

export const todoistArchiveSectionTool: ToolConfig<TodoistSectionIdParams, TodoistSectionResponse> =
  {
    id: 'todoist_archive_section',
    name: 'Todoist Archive Section',
    description: 'Archive a section.',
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
        description: 'ID of the section to archive',
      },
    },
    request: {
      ...TODOIST_ACTION,
      url: (params) => todoistUrl(`/sections/${todoistId(params.sectionId, 'sectionId')}/archive`),
      method: 'POST',
    },
    transformResponse: async (response) => ({
      success: true,
      output: { section: mapSection(await response.json()) },
    }),
    outputs: {
      section: {
        type: 'object',
        description: 'The archived section',
        properties: SECTION_PROPERTIES,
      },
    },
  }
