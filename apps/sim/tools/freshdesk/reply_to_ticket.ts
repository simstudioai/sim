import { FRESHDESK_CONVERSATION_PROPERTIES } from '@/tools/freshdesk/outputs'
import { FRESHDESK_TICKET_ID_PARAM } from '@/tools/freshdesk/params'
import type {
  FreshdeskConversationResponse,
  FreshdeskReplyToTicketParams,
} from '@/tools/freshdesk/types'
import { FRESHDESK_AUTH_PARAMS, FRESHDESK_OAUTH, freshdeskId } from '@/tools/freshdesk/utils'
import {
  FRESHWORKS_ERROR_EXTRACTOR,
  freshworksBody,
  freshworksList,
  freshworksWholeNumber,
  mapFreshworksFields,
} from '@/tools/shared/freshworks'
import type { InternalToolConfig } from '@/tools/types'

export const freshdeskReplyToTicketTool: InternalToolConfig<
  FreshdeskReplyToTicketParams,
  FreshdeskConversationResponse
> = {
  id: 'freshdesk_reply_to_ticket',
  name: 'Freshdesk Reply to Ticket',
  description:
    'Send a reply to the requester of a ticket by email, optionally with files attached.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_TICKET_ID_PARAM,
    body: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Reply as HTML',
    },
    fromEmail: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Support address to send from; the global support address when omitted',
    },
    userId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the agent replying',
    },
    ccEmails: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated email addresses to copy',
    },
    bccEmails: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated email addresses to blind-copy',
    },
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
      ticketId: freshdeskId(params.ticketId, 'ticketId'),
      body: freshworksBody({
        body: params.body,
        from_email: params.fromEmail?.trim(),
        user_id: freshworksWholeNumber(params.userId, 'userId'),
        cc_emails: freshworksList(params.ccEmails, 'ccEmails'),
        bcc_emails: freshworksList(params.bccEmails, 'bccEmails'),
      }),
      files: params.files,
    }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      conversation: mapFreshworksFields(await response.json(), FRESHDESK_CONVERSATION_PROPERTIES),
    },
  }),
  outputs: {
    conversation: {
      type: 'object',
      description: 'The reply',
      properties: FRESHDESK_CONVERSATION_PROPERTIES,
    },
  },
}
