import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_CONVERSATION_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceConversationResponse,
  FreshserviceUpdateConversationParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceId,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceUpdateConversationTool: ToolConfig<
  FreshserviceUpdateConversationParams,
  FreshserviceConversationResponse
> = {
  id: 'freshservice_update_conversation',
  name: 'Freshservice Update Conversation',
  description: 'Edit a note on a ticket. Replies cannot be edited.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    conversationId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the note',
    },
    body: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'New content as HTML',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/conversations/${freshserviceId(params.conversationId, 'conversationId')}`
      ),
    method: 'PUT',
    body: (params) => ({ body: params.body }),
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
