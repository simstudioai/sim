import type { TodoistLabelListResponse, TodoistSearchParams } from '@/tools/todoist/types'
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

export const todoistSearchLabelsTool: ToolConfig<TodoistSearchParams, TodoistLabelListResponse> = {
  id: 'todoist_search_labels',
  name: 'Todoist Search Labels',
  description:
    "Find the user's personal labels by name, case-insensitively. Use * as a wildcard. Returns one page; pass nextCursor back as cursor for the next.",
  version: '1.0.0',
  effect: 'read',
  oauth: TODOIST_OAUTH,
  errorExtractor: TODOIST_ERROR_EXTRACTOR,
  params: {
    ...TODOIST_AUTH_PARAMS,
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Text to match label names against. Matched literally unless it has * as a wildcard',
    },
    ...TODOIST_PAGE_PARAMS,
  },
  request: {
    ...TODOIST_READ,
    url: (params) =>
      todoistUrl('/labels/search', {
        query: params.query,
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
      description: 'Matching personal labels on this page',
      items: { type: 'object', properties: LABEL_PROPERTIES },
    },
    nextCursor: NEXT_CURSOR_OUTPUT,
  },
}
