import { FRESHDESK_TICKET_PROPERTIES } from '@/tools/freshdesk/outputs'
import { FRESHDESK_TICKET_ID_PARAM } from '@/tools/freshdesk/params'
import type { FreshdeskGetTicketParams, FreshdeskTicketResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskId,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import {
  FRESHWORKS_ERROR_EXTRACTOR,
  freshworksList,
  mapFreshworksFields,
} from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskGetTicketTool: ToolConfig<FreshdeskGetTicketParams, FreshdeskTicketResponse> =
  {
    id: 'freshdesk_get_ticket',
    name: 'Freshdesk Get Ticket',
    description: 'Read a ticket by ID.',
    version: '1.0.0',
    effect: 'read',
    oauth: FRESHDESK_OAUTH,
    errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
    params: {
      ...FRESHDESK_AUTH_PARAMS,
      ...FRESHDESK_TICKET_ID_PARAM,
      include: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Extra details to include, comma-separated: requester, company, stats. Each costs an extra API credit',
      },
    },
    request: {
      ...FRESHDESK_READ,
      url: (params) =>
        freshdeskUrl(params.domain, `/tickets/${freshdeskId(params.ticketId, 'ticketId')}`, {
          include: freshworksList(params.include, 'include')?.join(','),
        }),
    },
    transformResponse: async (response) => ({
      success: true,
      output: { ticket: mapFreshworksFields(await response.json(), FRESHDESK_TICKET_PROPERTIES) },
    }),
    outputs: {
      ticket: {
        type: 'object',
        description: 'The ticket',
        properties: FRESHDESK_TICKET_PROPERTIES,
      },
    },
  }
