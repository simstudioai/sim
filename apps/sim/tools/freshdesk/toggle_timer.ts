import { FRESHDESK_TIME_ENTRY_PROPERTIES } from '@/tools/freshdesk/outputs'
import { FRESHDESK_TIME_ENTRY_ID_PARAM } from '@/tools/freshdesk/params'
import type {
  FreshdeskTimeEntryIdParams,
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

export const freshdeskToggleTimerTool: ToolConfig<
  FreshdeskTimeEntryIdParams,
  FreshdeskTimeEntryResponse
> = {
  id: 'freshdesk_toggle_timer',
  name: 'Freshdesk Start or Stop Timer',
  description: 'Start the timer of a time entry when it is stopped, or stop it when it runs.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_TIME_ENTRY_ID_PARAM,
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(
        params.domain,
        `/time_entries/${freshdeskId(params.timeEntryId, 'timeEntryId')}/toggle_timer`
      ),
    method: 'PUT',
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
