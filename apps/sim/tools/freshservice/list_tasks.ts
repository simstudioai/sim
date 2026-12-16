import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TASK_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListTasksParams,
  FreshserviceTasksResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceNextPage,
  freshservicePage,
  freshserviceTaskPath,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListTasksTool: ToolConfig<
  FreshserviceListTasksParams,
  FreshserviceTasksResponse
> = {
  id: 'freshservice_list_tasks',
  name: 'Freshservice List Tasks',
  description: 'List the tasks on a ticket, problem, change or release.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    recordType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Record type: ticket (default), problem, change or release',
    },
    recordId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the record, such as 12 or INC-12',
    },
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, freshserviceTaskPath(params), freshservicePage(params)),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        tasks: toArray(data.tasks).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_TASK_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    tasks: {
      type: 'array',
      description: 'Tasks on this page',
      items: { type: 'object', properties: FRESHSERVICE_TASK_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
