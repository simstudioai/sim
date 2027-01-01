import { FRESHDESK_CONVERSATION_PROPERTIES } from '@/tools/freshdesk/outputs'
import { FRESHDESK_TICKET_ID_PARAM } from '@/tools/freshdesk/params'
import type {
  FreshdeskConversationsResponse,
  FreshdeskListConversationsParams,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_PAGE_PARAMS,
  FRESHDESK_READ,
  freshdeskId,
  freshdeskNextPage,
  freshdeskPage,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, NEXT_PAGE_OUTPUT } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskListConversationsTool: ToolConfig<
  FreshdeskListConversationsParams,
  FreshdeskConversationsResponse
> = {
  id: 'freshdesk_list_conversations',
  name: 'Freshdesk List Conversations',
  description: 'List the replies and notes on a ticket, oldest first.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_TICKET_ID_PARAM,
    ...FRESHDESK_PAGE_PARAMS,
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(
        params.domain,
        `/tickets/${freshdeskId(params.ticketId, 'ticketId')}/conversations`,
        freshdeskPage(params)
      ),
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      conversations: mapFreshdeskList(await response.json(), FRESHDESK_CONVERSATION_PROPERTIES),
      nextPage: freshdeskNextPage(response),
    },
  }),
  outputs: {
    conversations: {
      type: 'array',
      description: 'Replies and notes on this page',
      items: { type: 'object', properties: FRESHDESK_CONVERSATION_PROPERTIES },
    },
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
