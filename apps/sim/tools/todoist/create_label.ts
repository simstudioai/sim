import { toBooleanFromInput } from '@sim/utils/coerce'
import { filterUndefined } from '@sim/utils/object'
import type { TodoistCreateLabelParams, TodoistLabelResponse } from '@/tools/todoist/types'
import {
  LABEL_FIELD_PARAMS,
  LABEL_PROPERTIES,
  mapLabel,
  optionalText,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_WRITE,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistCreateLabelTool: ToolConfig<TodoistCreateLabelParams, TodoistLabelResponse> = {
  id: 'todoist_create_label',
  name: 'Todoist Create Label',
  description:
    'Create a personal label. Free plans have a limit on personal labels, past which Todoist refuses the request.',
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
      description: 'Label name',
    },
    ...LABEL_FIELD_PARAMS,
  },
  request: {
    ...TODOIST_WRITE,
    url: () => todoistUrl('/labels'),
    body: (params) =>
      filterUndefined({
        name: params.name,
        color: optionalText(params.color),
        is_favorite: toBooleanFromInput(params.isFavorite),
      }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { label: mapLabel(await response.json()) },
  }),
  outputs: {
    label: { type: 'object', description: 'The created label', properties: LABEL_PROPERTIES },
  },
}
