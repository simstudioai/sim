import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TICKET_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceMoveTicketParams,
  FreshserviceTicketResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceBody,
  freshserviceId,
  freshserviceNumber,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceMoveTicketTool: ToolConfig<
  FreshserviceMoveTicketParams,
  FreshserviceTicketResponse
> = {
  id: 'freshservice_move_ticket',
  name: 'Freshservice Move Ticket',
  description: 'Move a ticket to another workspace.',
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
    workspaceId: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the workspace to move it to',
    },
    groupId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the group to assign',
    },
    responderId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID of the agent to assign',
    },
    requesterId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Freshservice for MSPs only, and required there: user ID of the contact in the new client to set as requester',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/tickets/${freshserviceId(params.ticketId, 'ticketId')}/move_workspace`
      ),
    method: 'PUT',
    body: (params) =>
      freshserviceBody({
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
        group_id: freshserviceNumber(params.groupId, 'groupId'),
        responder_id: freshserviceNumber(params.responderId, 'responderId'),
        requester_id: freshserviceNumber(params.requesterId, 'requesterId'),
      }),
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
