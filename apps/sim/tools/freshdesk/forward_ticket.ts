import { FRESHDESK_CONVERSATION_PROPERTIES } from '@/tools/freshdesk/outputs'
import { FRESHDESK_TICKET_ID_PARAM } from '@/tools/freshdesk/params'
import type {
  FreshdeskConversationResponse,
  FreshdeskForwardTicketParams,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskBoolean,
  freshdeskId,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import {
  FRESHWORKS_ERROR_EXTRACTOR,
  freshworksBody,
  freshworksList,
  mapFreshworksFields,
} from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskForwardTicketTool: ToolConfig<
  FreshdeskForwardTicketParams,
  FreshdeskConversationResponse
> = {
  id: 'freshdesk_forward_ticket',
  name: 'Freshdesk Forward Ticket',
  description: 'Forward a ticket by email to people outside the helpdesk.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_TICKET_ID_PARAM,
    toEmails: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comma-separated email addresses to forward to',
    },
    body: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Message to send with the ticket, as HTML',
    },
    fromEmail: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Support address to send from; the global support address when omitted',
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
    includeQuotedText: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether to include the earlier conversation (default true)',
    },
    includeOriginalAttachments: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: "Whether to include the ticket's attachments (default true)",
    },
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(params.domain, `/tickets/${freshdeskId(params.ticketId, 'ticketId')}/forward`),
    method: 'POST',
    body: (params) => {
      const toEmails = freshworksList(params.toEmails, 'toEmails')
      if (!toEmails?.length) throw new Error('toEmails is required')
      return freshworksBody({
        body: params.body,
        to_emails: toEmails,
        from_email: params.fromEmail?.trim(),
        cc_emails: freshworksList(params.ccEmails, 'ccEmails'),
        bcc_emails: freshworksList(params.bccEmails, 'bccEmails'),
        include_quoted_text: freshdeskBoolean(params.includeQuotedText, 'includeQuotedText'),
        include_original_attachments: freshdeskBoolean(
          params.includeOriginalAttachments,
          'includeOriginalAttachments'
        ),
      })
    },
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
      description: 'The forward, kept on the ticket as a private note',
      properties: FRESHDESK_CONVERSATION_PROPERTIES,
    },
  },
}
