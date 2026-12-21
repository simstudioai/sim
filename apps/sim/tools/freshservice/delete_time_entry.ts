import type {
  FreshserviceTimeEntryIdParams,
  FreshserviceTimeEntryIdResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceId,
  freshserviceUrl,
  parseFreshserviceId,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceDeleteTimeEntryTool: ToolConfig<
  FreshserviceTimeEntryIdParams,
  FreshserviceTimeEntryIdResponse
> = {
  id: 'freshservice_delete_time_entry',
  name: 'Freshservice Delete Time Entry',
  description: 'Permanently delete a time entry from a ticket. It cannot be restored.',
  version: '1.0.0',
  effect: 'write',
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
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/tickets/${freshserviceId(params.ticketId, 'ticketId')}/time_entries/${freshserviceId(params.timeEntryId, 'timeEntryId')}`
      ),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { timeEntryId: parseFreshserviceId(params?.timeEntryId) ?? '' },
  }),
  outputs: {
    timeEntryId: { type: 'string', description: 'ID of the deleted time entry' },
  },
}
