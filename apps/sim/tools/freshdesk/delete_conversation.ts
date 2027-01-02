import type {
  FreshdeskConversationIdParams,
  FreshdeskConversationIdResponse,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskId,
  freshdeskUrl,
  parseFreshdeskId,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskDeleteConversationTool: ToolConfig<
  FreshdeskConversationIdParams,
  FreshdeskConversationIdResponse
> = {
  id: 'freshdesk_delete_conversation',
  name: 'Freshdesk Delete Conversation',
  description: 'Delete a reply or note from a ticket.',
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
      description: 'ID of the reply or note, from List Conversations',
    },
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(
        params.domain,
        `/conversations/${freshdeskId(params.conversationId, 'conversationId')}`
      ),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { conversationId: parseFreshdeskId(params?.conversationId) ?? '' },
  }),
  outputs: {
    conversationId: { type: 'string', description: 'ID of the deleted reply or note' },
  },
}
