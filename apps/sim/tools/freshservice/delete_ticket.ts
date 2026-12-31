import type {
  FreshserviceDeleteTicketParams,
  FreshserviceTicketIdResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceId,
  freshserviceUrl,
  parseFreshserviceId,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceDeleteTicketTool: ToolConfig<
  FreshserviceDeleteTicketParams,
  FreshserviceTicketIdResponse
> = {
  id: 'freshservice_delete_ticket',
  name: 'Freshservice Delete Ticket',
  description:
    'Move a ticket to the trash. Deleting a parent service request also deletes its child tickets.',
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
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(params.domain, `/tickets/${freshserviceId(params.ticketId, 'ticketId')}`),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { ticketId: parseFreshserviceId(params?.ticketId) ?? '' },
  }),
  outputs: {
    ticketId: { type: 'string', description: 'ID of the ticket' },
  },
}
