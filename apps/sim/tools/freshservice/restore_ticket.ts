import type {
  FreshserviceRestoreTicketParams,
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

export const freshserviceRestoreTicketTool: ToolConfig<
  FreshserviceRestoreTicketParams,
  FreshserviceTicketIdResponse
> = {
  id: 'freshservice_restore_ticket',
  name: 'Freshservice Restore Ticket',
  description: 'Restore a ticket from the trash.',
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
      freshserviceUrl(
        params.domain,
        `/tickets/${freshserviceId(params.ticketId, 'ticketId')}/restore`
      ),
    method: 'PUT',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { ticketId: parseFreshserviceId(params?.ticketId) ?? '' },
  }),
  outputs: {
    ticketId: { type: 'string', description: 'ID of the ticket' },
  },
}
