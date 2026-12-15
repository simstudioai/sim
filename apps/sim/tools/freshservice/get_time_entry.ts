import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TIME_ENTRY_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceTimeEntryIdParams,
  FreshserviceTimeEntryResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceGetTimeEntryTool: ToolConfig<
  FreshserviceTimeEntryIdParams,
  FreshserviceTimeEntryResponse
> = {
  id: 'freshservice_get_time_entry',
  name: 'Freshservice Get Time Entry',
  description: 'Read one time entry on a ticket.',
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
    timeEntryId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Time entry ID, from List Time Entries',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/tickets/${freshserviceId(params.ticketId, 'ticketId')}/time_entries/${freshserviceId(params.timeEntryId, 'timeEntryId')}`
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { timeEntry: mapFreshservice(data.time_entry, FRESHSERVICE_TIME_ENTRY_PROPERTIES) },
    }
  },
  outputs: {
    timeEntry: {
      type: 'object',
      description: 'The time entry',
      properties: FRESHSERVICE_TIME_ENTRY_PROPERTIES,
    },
  },
}
