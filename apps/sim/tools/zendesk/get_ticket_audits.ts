import { toArray } from '@sim/utils/object'
import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import {
  AUDIT_OUTPUT_PROPERTIES,
  buildZendeskUrl,
  cursorPageQuery,
  extractCursorPagingInfo,
  METADATA_OUTPUT,
  PAGING_OUTPUT,
  pickDeclared,
  readZendeskJson,
  ZENDESK_ACCOUNT_PARAMS,
  ZENDESK_CURSOR_PARAMS,
  type ZendeskAccountParams,
  type ZendeskListResponse,
  type ZendeskPaginationParams,
  zendeskJsonHeaders,
  zendeskListOutput,
} from '@/tools/zendesk/types'

interface ZendeskGetTicketAuditsParams extends ZendeskAccountParams, ZendeskPaginationParams {
  ticketId: string
}

/** @see https://developer.zendesk.com/api-reference/ticketing/tickets/ticket_audits/#list-audits-for-a-ticket */
export const zendeskGetTicketAuditsTool: ToolConfig<
  ZendeskGetTicketAuditsParams,
  ZendeskListResponse<'audits'>
> = {
  id: 'zendesk_get_ticket_audits',
  name: 'Get Ticket Audits from Zendesk',
  description: 'List the full update history of a ticket, including field changes and comments',
  version: '1.0.0',
  effect: 'read',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_ACCOUNT_PARAMS,
    ticketId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Ticket ID as a numeric string (e.g., "12345")',
    },
    ...ZENDESK_CURSOR_PARAMS,
  },

  request: {
    url: (params) =>
      `${buildZendeskUrl(params.subdomain, `/tickets/${safeUrlPathSegment(params.ticketId, 'ticketId')}/audits`)}?${cursorPageQuery(params)}`,
    method: 'GET',
    headers: zendeskJsonHeaders,
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response, 'get_ticket_audits')
    const records = toArray(data.audits).map((record) =>
      pickDeclared(record, AUDIT_OUTPUT_PROPERTIES)
    )
    return zendeskListOutput('audits', records, extractCursorPagingInfo(data))
  },

  outputs: {
    audits: {
      type: 'array',
      description: 'Updates made to the ticket. Archived tickets return all audits at once',
      items: { type: 'object', properties: AUDIT_OUTPUT_PROPERTIES },
    },
    paging: PAGING_OUTPUT,
    metadata: METADATA_OUTPUT,
  },
}
