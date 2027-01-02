import { FRESHDESK_TICKET_ID_PARAM } from '@/tools/freshdesk/params'
import type { FreshdeskTicketIdParams, FreshdeskTicketIdResponse } from '@/tools/freshdesk/types'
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

export const freshdeskRestoreTicketTool: ToolConfig<
  FreshdeskTicketIdParams,
  FreshdeskTicketIdResponse
> = {
  id: 'freshdesk_restore_ticket',
  name: 'Freshdesk Restore Ticket',
  description: 'Bring a deleted ticket back from the trash.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_TICKET_ID_PARAM,
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(params.domain, `/tickets/${freshdeskId(params.ticketId, 'ticketId')}/restore`),
    method: 'PUT',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { ticketId: parseFreshdeskId(params?.ticketId) ?? '' },
  }),
  outputs: {
    ticketId: { type: 'string', description: 'ID of the ticket' },
  },
}
