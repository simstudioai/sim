import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TIME_ENTRY_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListTimeEntriesParams,
  FreshserviceTimeEntriesResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceNextPage,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListTimeEntriesTool: ToolConfig<
  FreshserviceListTimeEntriesParams,
  FreshserviceTimeEntriesResponse
> = {
  id: 'freshservice_list_time_entries',
  name: 'Freshservice List Time Entries',
  description: 'List the time logged on a ticket.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    ticketId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Ticket ID, such as 12 or INC-12',
    },
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/tickets/${freshserviceId(params.ticketId, 'ticketId')}/time_entries`,
        freshservicePage(params)
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        timeEntries: toArray(data.time_entries).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_TIME_ENTRY_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    timeEntries: {
      type: 'array',
      description: 'Time entries on this page',
      items: { type: 'object', properties: FRESHSERVICE_TIME_ENTRY_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
