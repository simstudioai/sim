import type { TodoistLabelListResponse, TodoistPageOnlyParams } from '@/tools/todoist/types'
import {
  LABEL_PROPERTIES,
  mapLabel,
  NEXT_CURSOR_OUTPUT,
  readPage,
  TODOIST_AUTH_PARAMS,
  TODOIST_ERROR_EXTRACTOR,
  TODOIST_OAUTH,
  TODOIST_PAGE_PARAMS,
  TODOIST_READ,
  todoistUrl,
} from '@/tools/todoist/utils'
import type { ToolConfig } from '@/tools/types'

export const todoistListLabelsTool: ToolConfig<TodoistPageOnlyParams, TodoistLabelListResponse> = {
  id: 'todoist_list_labels',
  name: 'Todoist List Labels',
  description:
    "List the user's personal labels. Returns one page; pass nextCursor back as cursor for the next.",
  version: '1.0.0',
  effect: 'read',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    ...TODOIST_PAGE_PARAMS,
  },
  request: {
    ...TODOIST_READ,
    url: (params) =>
      todoistUrl('/labels', {
        cursor: params.cursor,
        limit: params.limit,
      }),
  },
  transformResponse: async (response) => {
    const { results, nextCursor } = await readPage(response)
    return { success: true, output: { labels: results.map(mapLabel), nextCursor } }
  },
  outputs: {
    labels: {
      type: 'array',
      description: 'Personal labels on this page',
      items: { type: 'object', properties: LABEL_PROPERTIES },
    },
    nextCursor: NEXT_CURSOR_OUTPUT,
  },
}
