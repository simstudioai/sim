import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_CONVERSATION_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceConversationsResponse,
  FreshserviceListConversationsParams,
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

export const freshserviceListConversationsTool: ToolConfig<
  FreshserviceListConversationsParams,
  FreshserviceConversationsResponse
> = {
  id: 'freshservice_list_conversations',
  name: 'Freshservice List Conversations',
  description: 'List the replies and notes on a ticket.',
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
    orderBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Field to sort by: created_at (default) or updated_at',
    },
    orderType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort order: desc (default) or asc',
    },
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/tickets/${freshserviceId(params.ticketId, 'ticketId')}/conversations`,
        {
          order_by: params.orderBy?.trim() || undefined,
          order_type: params.orderType?.trim() || undefined,
          ...freshservicePage(params),
        }
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        conversations: toArray(data.conversations).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_CONVERSATION_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    conversations: {
      type: 'array',
      description: 'Replies and notes on this page',
      items: { type: 'object', properties: FRESHSERVICE_CONVERSATION_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
