import { FRESHDESK_TIME_ENTRY_PROPERTIES } from '@/tools/freshdesk/outputs'
import {
  FRESHDESK_TICKET_ID_PARAM,
  FRESHDESK_TIME_ENTRY_PARAMS,
  freshdeskTimeEntryBody,
} from '@/tools/freshdesk/params'
import type {
  FreshdeskCreateTimeEntryParams,
  FreshdeskTimeEntryResponse,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskId,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskCreateTimeEntryTool: ToolConfig<
  FreshdeskCreateTimeEntryParams,
  FreshdeskTimeEntryResponse
> = {
  id: 'freshdesk_create_time_entry',
  name: 'Freshdesk Create Time Entry',
  description:
    'Log time on a ticket. Without timeSpent, or with a startTime, a timer starts instead unless timerRunning is false.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_TICKET_ID_PARAM,
    ...FRESHDESK_TIME_ENTRY_PARAMS,
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(
        params.domain,
        `/tickets/${freshdeskId(params.ticketId, 'ticketId')}/time_entries`
      ),
    method: 'POST',
    body: (params) => freshdeskTimeEntryBody(params),
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      timeEntry: mapFreshworksFields(await response.json(), FRESHDESK_TIME_ENTRY_PROPERTIES),
    },
  }),
  outputs: {
    timeEntry: {
      type: 'object',
      description: 'The time entry',
      properties: FRESHDESK_TIME_ENTRY_PROPERTIES,
    },
  },
}
