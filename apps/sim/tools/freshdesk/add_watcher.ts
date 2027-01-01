import { FRESHDESK_TICKET_ID_PARAM } from '@/tools/freshdesk/params'
import type { FreshdeskTicketIdResponse, FreshdeskWatcherParams } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskId,
  freshdeskUrl,
  parseFreshdeskId,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, freshworksWholeNumber } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskAddWatcherTool: ToolConfig<
  FreshdeskWatcherParams,
  FreshdeskTicketIdResponse
> = {
  id: 'freshdesk_add_watcher',
  name: 'Freshdesk Add Watcher',
  description: 'Make an agent a watcher of a ticket, so they are emailed about its updates.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_TICKET_ID_PARAM,
    userId: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'User ID of the agent to add as a watcher',
    },
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(params.domain, `/tickets/${freshdeskId(params.ticketId, 'ticketId')}/watch`),
    method: 'POST',
    body: (params) => {
      const userId = freshworksWholeNumber(params.userId, 'userId')
      if (userId === undefined) throw new Error('userId is required')
      return { user_id: userId }
    },
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { ticketId: parseFreshdeskId(params?.ticketId) ?? '' },
  }),
  outputs: {
    ticketId: { type: 'string', description: 'ID of the ticket' },
  },
}
