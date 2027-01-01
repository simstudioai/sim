import { toBooleanFromInput } from '@sim/utils/coerce'
import { filterUndefined } from '@sim/utils/object'
import type { TodoistLabelResponse, TodoistUpdateLabelParams } from '@/tools/todoist/types'
import {
  LABEL_FIELD_PARAMS,
  LABEL_PROPERTIES,
  mapLabel,
  optionalText,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_WRITE,
  todoistId,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistUpdateLabelTool: ToolConfig<TodoistUpdateLabelParams, TodoistLabelResponse> = {
  id: 'todoist_update_label',
  name: 'Todoist Update Label',
  description:
    'Rename a personal label or change its color or favorite status. Give at least one field; fields left blank keep their value.',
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
      description: 'ID of the personal label to update',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New label name',
    },
    ...LABEL_FIELD_PARAMS,
  },
  request: {
    ...TODOIST_WRITE,
    url: (params) => todoistUrl(`/labels/${todoistId(params.labelId, 'labelId')}`),
    body: (params) =>
      filterUndefined({
        name: optionalText(params.name),
        color: optionalText(params.color),
        is_favorite: toBooleanFromInput(params.isFavorite),
      }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { label: mapLabel(await response.json()) },
  }),
  outputs: {
    label: { type: 'object', description: 'The updated label', properties: LABEL_PROPERTIES },
  },
}
