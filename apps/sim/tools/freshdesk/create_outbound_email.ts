import { FRESHDESK_TICKET_PROPERTIES } from '@/tools/freshdesk/outputs'
import { FRESHDESK_TICKET_PARAMS, freshdeskTicketBody } from '@/tools/freshdesk/params'
import type {
  FreshdeskCreateOutboundEmailParams,
  FreshdeskTicketResponse,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

const {
  description,
  requesterName,
  status,
  priority,
  ticketType,
  groupId,
  dueBy,
  firstResponseDueBy,
  ccEmails,
  tags,
  customFields,
} = FRESHDESK_TICKET_PARAMS

export const freshdeskCreateOutboundEmailTool: ToolConfig<
  FreshdeskCreateOutboundEmailParams,
  FreshdeskTicketResponse
> = {
  id: 'freshdesk_create_outbound_email',
  name: 'Freshdesk Create Outbound Email',
  description:
    'Email a customer first, as a new ticket. It is assigned to the sending agent and closed by default, and its subject and description cannot be changed later.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    email: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: "Recipient's email address; a new contact is added when none has it",
    },
    subject: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Email subject',
    },
    emailConfigId: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the support email address to send from',
    },
    description: { ...description, description: 'Email content; HTML is allowed' },
    requesterName,
    status: { ...status, description: `${status.description} (default 5 closed)` },
    priority,
    ticketType,
    groupId,
    dueBy,
    firstResponseDueBy,
    ccEmails,
    tags,
    customFields,
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) => freshdeskUrl(params.domain, '/tickets/outbound_email'),
    method: 'POST',
    body: (params) =>
      freshdeskTicketBody({
        email: params.email,
        subject: params.subject,
        emailConfigId: params.emailConfigId,
        description: params.description,
        requesterName: params.requesterName,
        status: params.status,
        priority: params.priority,
        ticketType: params.ticketType,
        groupId: params.groupId,
        dueBy: params.dueBy,
        firstResponseDueBy: params.firstResponseDueBy,
        ccEmails: params.ccEmails,
        tags: params.tags,
        customFields: params.customFields,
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
