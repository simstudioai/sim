import { toArray } from '@sim/utils/object'
import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import {
  buildZendeskUrl,
  cursorPageQuery,
  extractCursorPagingInfo,
  METADATA_OUTPUT,
  PAGING_OUTPUT,
  pickDeclared,
  readZendeskJson,
  TICKET_FIELD_OUTPUT_PROPERTIES,
  ZENDESK_ACCOUNT_PARAMS,
  ZENDESK_CURSOR_PARAMS,
  type ZendeskAccountParams,
  type ZendeskListResponse,
  type ZendeskPaginationParams,
  zendeskJsonHeaders,
  zendeskListOutput,
} from '@/tools/zendesk/types'

type ZendeskGetTicketFieldsParams = ZendeskAccountParams & ZendeskPaginationParams

/** @see https://developer.zendesk.com/api-reference/ticketing/tickets/ticket_fields/#list-ticket-fields */
export const zendeskGetTicketFieldsTool: ToolConfig<
  ZendeskGetTicketFieldsParams,
  ZendeskListResponse<'ticket_fields'>
> = {
  id: 'zendesk_get_ticket_fields',
  name: 'Get Ticket Fields from Zendesk',
  description: 'List system and custom ticket fields with their IDs and dropdown options',
  version: '1.0.0',
  effect: 'read',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_ACCOUNT_PARAMS,
    ...ZENDESK_CURSOR_PARAMS,
  },

  request: {
    url: (params) =>
      `${buildZendeskUrl(params.subdomain, '/ticket_fields')}?${cursorPageQuery(params)}`,
    method: 'GET',
    headers: zendeskJsonHeaders,
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response, 'get_ticket_fields')
    const records = toArray(data.ticket_fields).map((record) =>
      pickDeclared(record, TICKET_FIELD_OUTPUT_PROPERTIES)
    )
    return zendeskListOutput('ticket_fields', records, extractCursorPagingInfo(data))
  },

  outputs: {
    ticket_fields: {
      type: 'array',
      description: 'Ticket fields',
      items: { type: 'object', properties: TICKET_FIELD_OUTPUT_PROPERTIES },
    },
    paging: PAGING_OUTPUT,
    metadata: METADATA_OUTPUT,
  },
}
