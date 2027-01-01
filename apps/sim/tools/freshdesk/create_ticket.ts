import { FRESHDESK_TICKET_PROPERTIES } from '@/tools/freshdesk/outputs'
import { FRESHDESK_TICKET_PARAMS, freshdeskNewTicketBody } from '@/tools/freshdesk/params'
import type { FreshdeskCreateTicketParams, FreshdeskTicketResponse } from '@/tools/freshdesk/types'
import { FRESHDESK_AUTH_PARAMS, FRESHDESK_OAUTH } from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, mapFreshworksFields } from '@/tools/shared/freshworks'
import type { InternalToolConfig } from '@/tools/types'

export const freshdeskCreateTicketTool: InternalToolConfig<
  FreshdeskCreateTicketParams,
  FreshdeskTicketResponse
> = {
  id: 'freshdesk_create_ticket',
  name: 'Freshdesk Create Ticket',
  description:
    'Create a ticket, optionally with files attached. Give the requester by email, contact ID, phone, Twitter handle, Facebook ID or external ID.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_TICKET_PARAMS,
    files: {
      type: 'file[]',
      required: false,
      visibility: 'user-or-llm',
      description: "Files to attach; all of a ticket's files must total 20 MB or less",
    },
  },
  operation: {
    input: (params) => ({
      domain: params.domain,
      accessToken: params.accessToken,
      body: freshdeskNewTicketBody(params),
      files: params.files,
    }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { ticket: mapFreshworksFields(await response.json(), FRESHDESK_TICKET_PROPERTIES) },
  }),
  outputs: {
    ticket: { type: 'object', description: 'The ticket', properties: FRESHDESK_TICKET_PROPERTIES },
  },
}
