import { FRESHDESK_CONVERSATION_PROPERTIES } from '@/tools/freshdesk/outputs'
import { FRESHDESK_TICKET_ID_PARAM } from '@/tools/freshdesk/params'
import type { FreshdeskAddNoteParams, FreshdeskConversationResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  freshdeskBoolean,
  freshdeskId,
} from '@/tools/freshdesk/utils'
import {
  FRESHWORKS_ERROR_EXTRACTOR,
  freshworksBody,
  freshworksList,
  freshworksWholeNumber,
  mapFreshworksFields,
} from '@/tools/shared/freshworks'
import type { InternalToolConfig } from '@/tools/types'

export const freshdeskAddNoteTool: InternalToolConfig<
  FreshdeskAddNoteParams,
  FreshdeskConversationResponse
> = {
  id: 'freshdesk_add_note',
  name: 'Freshdesk Add Note',
  description:
    'Add a note to a ticket, private to agents by default, optionally notifying people and attaching files.',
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
      description: 'Note as HTML',
    },
    private: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether only agents can see the note (default true)',
    },
    incoming: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether the note appears as coming from outside (default false)',
    },
    notifyEmails: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated email addresses of agents or users to notify',
    },
    userId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the agent or contact adding the note',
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
        private: freshdeskBoolean(params.private, 'private'),
        incoming: freshdeskBoolean(params.incoming, 'incoming'),
        notify_emails: freshworksList(params.notifyEmails, 'notifyEmails'),
        user_id: freshworksWholeNumber(params.userId, 'userId'),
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
      description: 'The note',
      properties: FRESHDESK_CONVERSATION_PROPERTIES,
    },
  },
}
