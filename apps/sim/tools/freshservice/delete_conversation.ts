import type {
  FreshserviceConversationIdResponse,
  FreshserviceDeleteConversationParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceId,
  freshserviceUrl,
  parseFreshserviceId,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceDeleteConversationTool: ToolConfig<
  FreshserviceDeleteConversationParams,
  FreshserviceConversationIdResponse
> = {
  id: 'freshservice_delete_conversation',
  name: 'Freshservice Delete Conversation',
  description:
    'Delete a reply or note from a ticket. Deleting a reply does not recall the email the requester received.',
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
      description: 'ID of the reply or note, from List Conversations',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/conversations/${freshserviceId(params.conversationId, 'conversationId')}`
      ),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { conversationId: parseFreshserviceId(params?.conversationId) ?? '' },
  }),
  outputs: {
    conversationId: { type: 'string', description: 'ID of the deleted reply or note' },
  },
}
