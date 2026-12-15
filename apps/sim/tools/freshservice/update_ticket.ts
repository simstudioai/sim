import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TICKET_PROPERTIES } from '@/tools/freshservice/outputs'
import { FRESHSERVICE_TICKET_PARAMS } from '@/tools/freshservice/params'
import type {
  FreshserviceTicketResponse,
  FreshserviceUpdateTicketParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceId,
  freshserviceTicketBody,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceUpdateTicketTool: ToolConfig<
  FreshserviceUpdateTicketParams,
  FreshserviceTicketResponse
> = {
  id: 'freshservice_update_ticket',
  name: 'Freshservice Update Ticket',
  description: 'Change the fields of a ticket. Fields left out stay as they are.',
  version: '1.0.0',
  effect: 'write',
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
    ...FRESHSERVICE_TICKET_PARAMS,
    bypassMandatory: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Skip required-field checks; the API key must belong to an admin',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(params.domain, `/tickets/${freshserviceId(params.ticketId, 'ticketId')}`, {
        bypass_mandatory: params.bypassMandatory || undefined,
      }),
    method: 'PUT',
    body: (params) => freshserviceTicketBody(params),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { ticket: mapFreshservice(data.ticket, FRESHSERVICE_TICKET_PROPERTIES) },
    }
  },
  outputs: {
    ticket: {
      type: 'object',
      description: 'The ticket',
      properties: FRESHSERVICE_TICKET_PROPERTIES,
    },
  },
}
