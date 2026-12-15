import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_CONVERSATION_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceAddTicketNoteParams,
  FreshserviceConversationResponse,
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

export const freshserviceAddTicketNoteTool: InternalToolConfig<
  FreshserviceAddTicketNoteParams,
  FreshserviceConversationResponse
> = {
  id: 'freshservice_add_ticket_note',
  name: 'Freshservice Add Ticket Note',
  description: 'Add a note to a ticket. Notes are private to agents unless made public.',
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
      description: 'Note as HTML',
    },
    private: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether only agents can see the note (default true)',
    },
    notifyEmails: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated email addresses to notify',
    },
    userId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID of the agent adding the note',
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
        private: params.private ?? true,
        notify_emails: freshserviceList(params.notifyEmails, 'notifyEmails'),
        user_id: freshserviceNumber(params.userId, 'userId'),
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
