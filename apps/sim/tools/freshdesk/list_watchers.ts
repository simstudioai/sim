import { toArray, toRecord } from '@sim/utils/object'
import { FRESHDESK_TICKET_ID_PARAM } from '@/tools/freshdesk/params'
import type { FreshdeskTicketIdParams, FreshdeskWatchersResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskId,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskListWatchersTool: ToolConfig<
  FreshdeskTicketIdParams,
  FreshdeskWatchersResponse
> = {
  id: 'freshdesk_list_watchers',
  name: 'Freshdesk List Watchers',
  description: 'List the agents watching a ticket.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_TICKET_ID_PARAM,
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(params.domain, `/tickets/${freshdeskId(params.ticketId, 'ticketId')}/watchers`),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        watcherIds: toArray(data.watcher_ids).filter((id): id is number => typeof id === 'number'),
      },
    }
  },
  outputs: {
    watcherIds: {
      type: 'array',
      description: 'User IDs of the agents watching the ticket',
      items: { type: 'number' },
    },
  },
}
