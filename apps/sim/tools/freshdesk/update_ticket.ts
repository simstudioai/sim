import { FRESHDESK_TICKET_PROPERTIES } from '@/tools/freshdesk/outputs'
import {
  FRESHDESK_TICKET_ID_PARAM,
  FRESHDESK_TICKET_PARAMS,
  freshdeskTicketBody,
} from '@/tools/freshdesk/params'
import type { FreshdeskTicketResponse, FreshdeskUpdateTicketParams } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskId,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import {
  FRESHWORKS_ERROR_EXTRACTOR,
  mapFreshworksFields,
  requireChanges,
} from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

/** Update takes every ticket field Create does except cc_emails, which only a new ticket sets. */
const { ccEmails, ...UPDATABLE_TICKET_PARAMS } = FRESHDESK_TICKET_PARAMS

export const freshdeskUpdateTicketTool: ToolConfig<
  FreshdeskUpdateTicketParams,
  FreshdeskTicketResponse
> = {
  id: 'freshdesk_update_ticket',
  name: 'Freshdesk Update Ticket',
  description:
    'Change the fields of a ticket, such as its status, priority, assignee or custom fields. Only the fields given are changed; the subject and description of outbound tickets cannot be changed.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_TICKET_ID_PARAM,
    ...UPDATABLE_TICKET_PARAMS,
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(params.domain, `/tickets/${freshdeskId(params.ticketId, 'ticketId')}`),
    method: 'PUT',
    body: (params) => requireChanges(freshdeskTicketBody({ ...params, ccEmails: undefined })),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { ticket: mapFreshworksFields(await response.json(), FRESHDESK_TICKET_PROPERTIES) },
  }),
  outputs: {
    ticket: { type: 'object', description: 'The ticket', properties: FRESHDESK_TICKET_PROPERTIES },
  },
}
