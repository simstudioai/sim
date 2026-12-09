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

interface ZendeskGetViewTicketsParams extends ZendeskAccountParams, ZendeskPaginationParams {
  viewId: string
}

/** @see https://developer.zendesk.com/api-reference/ticketing/business-rules/views/#list-tickets-from-a-view */
export const zendeskGetViewTicketsTool: ToolConfig<
  ZendeskGetViewTicketsParams,
  ZendeskListResponse<'tickets'>
> = {
  id: 'zendesk_get_view_tickets',
  name: 'Get View Tickets from Zendesk',
  description: 'List the tickets in a view',
  version: '1.0.0',
  effect: 'read',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_ACCOUNT_PARAMS,
    viewId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'View ID as a numeric string, or "incoming", "my", or "my_groups"',
    },
    ...ZENDESK_CURSOR_PARAMS,
  },

  request: {
    url: (params) =>
      `${buildZendeskUrl(params.subdomain, `/views/${safeUrlPathSegment(params.viewId, 'viewId')}/tickets`)}?${cursorPageQuery(params)}`,
    method: 'GET',
    headers: zendeskJsonHeaders,
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response, 'get_view_tickets')
    const records = toArray<Record<string, unknown>>(data.tickets)
    return zendeskListOutput('tickets', records, extractCursorPagingInfo(data))
  },

  outputs: {
    tickets: TICKETS_ARRAY_OUTPUT,
    paging: PAGING_OUTPUT,
    metadata: METADATA_OUTPUT,
  },
}
