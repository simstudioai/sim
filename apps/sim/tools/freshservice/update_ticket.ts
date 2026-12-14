import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TICKET_PROPERTIES } from '@/tools/freshservice/outputs'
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
    subject: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Ticket subject',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Description; HTML is allowed',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Requester's email address",
    },
    requesterId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID of an existing requester, instead of an email',
    },
    phone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Requester's phone number",
    },
    requesterName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Requester's name",
    },
    status: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Status: 2 open, 3 pending, 4 resolved, 5 closed, or a custom status number',
    },
    priority: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Priority: 1 low, 2 medium, 3 high, 4 urgent',
    },
    urgency: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Urgency number',
    },
    impact: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Impact number',
    },
    source: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Channel number, such as 1 email, 2 portal, 3 phone, 4 chat',
    },
    category: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Category',
    },
    subCategory: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sub-category',
    },
    itemCategory: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Item category',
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
    departmentId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Department ID',
    },
    dueBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'When the ticket is due (ISO 8601)',
    },
    firstResponseDueBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'When the first response is due (ISO 8601)',
    },
    ccEmails: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated email addresses to copy',
    },
    tags: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated tags, replacing every tag on the ticket',
    },
    customFields: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Custom field values by field name, from List Ticket Fields',
    },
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
