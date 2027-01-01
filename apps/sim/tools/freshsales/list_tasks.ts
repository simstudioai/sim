import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSALES_TASK_PROPERTIES } from '@/tools/freshsales/outputs'
import type {
  FreshsalesListTasksParams,
  FreshsalesTasksPageResponse,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_PAGE_PARAM,
  FRESHSALES_READ,
  freshsalesNextPage,
  freshsalesPage,
  freshsalesTotal,
  freshsalesUrl,
  TOTAL_OUTPUT,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields, NEXT_PAGE_OUTPUT } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesListTasksTool: ToolConfig<
  FreshsalesListTasksParams,
  FreshsalesTasksPageResponse
> = {
  id: 'freshsales_list_tasks',
  name: 'Freshsales List Tasks',
  description: 'List tasks that match one filter, such as open tasks.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Which tasks to list, one at a time: open (default), due_today, due_tomorrow, overdue or completed',
    },
    ...FRESHSALES_PAGE_PARAM,
  },
  request: {
    ...FRESHSALES_READ,
    url: (params) =>
      freshsalesUrl(params.domain, '/tasks', {
        filter: params.filter?.trim() || 'open',
        page: freshsalesPage(params.page),
      }),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        tasks: toArray(data.tasks).map((entry) =>
          mapFreshworksFields(entry, FRESHSALES_TASK_PROPERTIES)
        ),
        total: freshsalesTotal(data.meta),
        nextPage: freshsalesNextPage(data.meta, params?.page),
      },
    }
  },
  outputs: {
    tasks: {
      type: 'array',
      description: 'Tasks on this page',
      items: { type: 'object', properties: FRESHSALES_TASK_PROPERTIES },
    },
    total: TOTAL_OUTPUT,
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
