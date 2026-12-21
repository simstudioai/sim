import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TICKET_PROPERTIES } from '@/tools/freshservice/outputs'
import { FRESHSERVICE_NEW_TICKET_PARAMS } from '@/tools/freshservice/params'
import type {
  FreshserviceCreateChildTicketParams,
  FreshserviceTicketResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceId,
  freshserviceNewTicketBody,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceCreateChildTicketTool: ToolConfig<
  FreshserviceCreateChildTicketParams,
  FreshserviceTicketResponse
> = {
  id: 'freshservice_create_child_ticket',
  name: 'Freshservice Create Child Ticket',
  description: 'Create a ticket under an existing ticket.',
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
      description: 'ID of the parent ticket, such as 12 or INC-12',
    },
    ...FRESHSERVICE_NEW_TICKET_PARAMS,
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/tickets/${freshserviceId(params.ticketId, 'ticketId')}/create_child_ticket`
      ),
    method: 'POST',
    body: (params) => freshserviceNewTicketBody(params),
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
