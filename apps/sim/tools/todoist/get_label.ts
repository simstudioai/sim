import type { TodoistLabelIdParams, TodoistLabelResponse } from '@/tools/todoist/types'
import {
  LABEL_PROPERTIES,
  mapLabel,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_READ,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistGetLabelTool: ToolConfig<TodoistLabelIdParams, TodoistLabelResponse> = {
  id: 'todoist_get_label',
  name: 'Todoist Get Label',
  description: 'Get a personal label by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    labelId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the personal label',
    },
  },
  request: {
    ...TODOIST_READ,
    url: (params) => todoistUrl(`/labels/${todoistId(params.labelId, 'labelId')}`),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { label: mapLabel(await response.json()) },
  }),
  outputs: {
    label: { type: 'object', description: 'The label', properties: LABEL_PROPERTIES },
  },
}
