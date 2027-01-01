import type { TodoistIdResponse, TodoistSectionIdParams } from '@/tools/todoist/types'
import {
  TODOIST_ACTION,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistDeleteSectionTool: ToolConfig<TodoistSectionIdParams, TodoistIdResponse> = {
  id: 'todoist_delete_section',
  name: 'Todoist Delete Section',
  description: 'Delete a section and all of its tasks.',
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
      description: 'ID of the section to delete',
    },
  },
  request: {
    ...TODOIST_ACTION,
    url: (params) => todoistUrl(`/sections/${todoistId(params.sectionId, 'sectionId')}`),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { id: String(params?.sectionId ?? '').trim() },
  }),
  outputs: {
    id: { type: 'string', description: 'ID of the deleted section' },
  },
}
