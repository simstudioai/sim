import type { TodoistIdResponse, TodoistLabelIdParams } from '@/tools/todoist/types'
import {
  TODOIST_ACTION,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistDeleteLabelTool: ToolConfig<TodoistLabelIdParams, TodoistIdResponse> = {
  id: 'todoist_delete_label',
  name: 'Todoist Delete Label',
  description: 'Delete a personal label. It is removed from every task that has it.',
  version: '1.0.0',
  effect: 'write',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    labelId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the personal label to delete',
    },
  },
  request: {
    ...TODOIST_ACTION,
    url: (params) => todoistUrl(`/labels/${todoistId(params.labelId, 'labelId')}`),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { id: String(params?.labelId ?? '').trim() },
  }),
  outputs: {
    id: { type: 'string', description: 'ID of the deleted label' },
  },
}
