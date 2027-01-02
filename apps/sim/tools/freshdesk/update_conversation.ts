import { FRESHDESK_CONVERSATION_PROPERTIES } from '@/tools/freshdesk/outputs'
import type {
  FreshdeskConversationResponse,
  FreshdeskUpdateConversationParams,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskId,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskUpdateConversationTool: ToolConfig<
  FreshdeskUpdateConversationParams,
  FreshdeskConversationResponse
> = {
  id: 'freshdesk_update_conversation',
  name: 'Freshdesk Update Conversation',
  description:
    'Change the text of a note. Only public and private notes can be edited, not replies.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    conversationId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the note, from List Conversations',
    },
    body: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'New note text as HTML',
    },
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(
        params.domain,
        `/conversations/${freshdeskId(params.conversationId, 'conversationId')}`
      ),
    method: 'PUT',
    body: (params) => ({ body: params.body }),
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
