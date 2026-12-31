import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_CONVERSATION_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceConversationResponse,
  FreshserviceReplyToTicketParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  freshserviceBody,
  freshserviceId,
  freshserviceList,
  freshserviceNumber,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { InternalToolConfig } from '@/tools/types'

export const freshserviceReplyToTicketTool: InternalToolConfig<
  FreshserviceReplyToTicketParams,
  FreshserviceConversationResponse
> = {
  id: 'freshservice_reply_to_ticket',
  name: 'Freshservice Reply to Ticket',
  description: 'Send a reply to the requester of a ticket by email.',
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
      description: 'Support address to send from; the account default when omitted',
    },
    userId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID of the agent replying',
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
      description: 'Files to attach, up to 40 MB in total',
    },
  },
  operation: {
    input: (params) => ({
      domain: params.domain,
      accessToken: params.accessToken,

      ticketId: freshserviceId(params.ticketId, 'ticketId'),
      body: freshserviceBody({
        body: params.body,
        from_email: params.fromEmail?.trim(),
        user_id: freshserviceNumber(params.userId, 'userId'),
        cc_emails: freshserviceList(params.ccEmails, 'ccEmails'),
        bcc_emails: freshserviceList(params.bccEmails, 'bccEmails'),
      }),
      files: params.files,
    }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        conversation: mapFreshservice(data.conversation, FRESHSERVICE_CONVERSATION_PROPERTIES),
      },
    }
  },
  outputs: {
    conversation: {
      type: 'object',
      description: 'The reply or note',
      properties: FRESHSERVICE_CONVERSATION_PROPERTIES,
    },
  },
}
