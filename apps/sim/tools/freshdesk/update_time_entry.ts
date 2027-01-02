import { FRESHDESK_TIME_ENTRY_PROPERTIES } from '@/tools/freshdesk/outputs'
import {
  FRESHDESK_TIME_ENTRY_ID_PARAM,
  FRESHDESK_TIME_ENTRY_PARAMS,
  freshdeskTimeEntryBody,
} from '@/tools/freshdesk/params'
import type {
  FreshdeskTimeEntryResponse,
  FreshdeskUpdateTimeEntryParams,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskId,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import {
  FRESHWORKS_ERROR_EXTRACTOR,
  mapFreshworksFields,
  requireChanges,
} from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskUpdateTimeEntryTool: ToolConfig<
  FreshdeskUpdateTimeEntryParams,
  FreshdeskTimeEntryResponse
> = {
  id: 'freshdesk_update_time_entry',
  name: 'Freshdesk Update Time Entry',
  description:
    'Change a time entry. The start time and agent cannot change while its timer runs, and timerRunning must differ from its current value.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_TIME_ENTRY_ID_PARAM,
    ...FRESHDESK_TIME_ENTRY_PARAMS,
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(
        params.domain,
        `/time_entries/${freshdeskId(params.timeEntryId, 'timeEntryId')}`
      ),
    method: 'PUT',
    body: (params) => requireChanges(freshdeskTimeEntryBody(params)),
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
