import { toArray } from '@sim/utils/object'
import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import {
  buildZendeskUrl,
  cursorPageQuery,
  extractCursorPagingInfo,
  METADATA_OUTPUT,
  PAGING_OUTPUT,
  readZendeskJson,
  TICKETS_ARRAY_OUTPUT,
  ZENDESK_ACCOUNT_PARAMS,
  ZENDESK_CURSOR_PARAMS,
  type ZendeskAccountParams,
  type ZendeskListResponse,
  type ZendeskPaginationParams,
  zendeskJsonHeaders,
  zendeskListOutput,
} from '@/tools/zendesk/types'

const TICKET_RELATIONS = ['requested', 'assigned', 'ccd', 'followed']

interface ZendeskGetUserTicketsParams extends ZendeskAccountParams, ZendeskPaginationParams {
  userId: string
  ticketRelation?: string
}

/** @see https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/#list-tickets */
export const zendeskGetUserTicketsTool: ToolConfig<
  ZendeskGetUserTicketsParams,
  ZendeskListResponse<'tickets'>
> = {
  id: 'zendesk_get_user_tickets',
  name: 'Get User Tickets from Zendesk',
  description: "List the tickets a user requested, is assigned, is CC'd on, or follows",
  version: '1.0.0',
  effect: 'read',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_ACCOUNT_PARAMS,
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User ID as a numeric string (e.g., "12345")',
    },
    ticketRelation: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'How the user relates to the tickets: "requested" (default), "assigned", "ccd", or "followed"',
    },
    ...ZENDESK_CURSOR_PARAMS,
  },

  request: {
    url: (params) => {
      const relation = params.ticketRelation || 'requested'
      if (!TICKET_RELATIONS.includes(relation)) {
        throw new Error(`ticketRelation must be one of: ${TICKET_RELATIONS.join(', ')}`)
      }
      const path = `/users/${safeUrlPathSegment(params.userId, 'userId')}/tickets/${relation}`
      return `${buildZendeskUrl(params.subdomain, path)}?${cursorPageQuery(params)}`
    },
    method: 'GET',
    headers: zendeskJsonHeaders,
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response, 'get_user_tickets')
    const records = toArray<Record<string, unknown>>(data.tickets)
    return zendeskListOutput('tickets', records, extractCursorPagingInfo(data))
  },

  outputs: {
    tickets: TICKETS_ARRAY_OUTPUT,
    paging: PAGING_OUTPUT,
    metadata: METADATA_OUTPUT,
  },
}
