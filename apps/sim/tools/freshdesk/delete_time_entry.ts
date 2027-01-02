import { FRESHDESK_TIME_ENTRY_ID_PARAM } from '@/tools/freshdesk/params'
import type {
  FreshdeskTimeEntryIdParams,
  FreshdeskTimeEntryIdResponse,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskId,
  freshdeskUrl,
  parseFreshdeskId,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskDeleteTimeEntryTool: ToolConfig<
  FreshdeskTimeEntryIdParams,
  FreshdeskTimeEntryIdResponse
> = {
  id: 'freshdesk_delete_time_entry',
  name: 'Freshdesk Delete Time Entry',
  description: 'Delete a time entry for good. This cannot be undone.',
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
        `/time_entries/${freshdeskId(params.timeEntryId, 'timeEntryId')}`
      ),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { timeEntryId: parseFreshdeskId(params?.timeEntryId) ?? '' },
  }),
  outputs: {
    timeEntryId: { type: 'string', description: 'ID of the deleted time entry' },
  },
}
