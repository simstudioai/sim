import { toStringOrNull } from '@sim/utils/coerce'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftTeamsAddChatMemberParams,
  MicrosoftTeamsAddChatMemberResponse,
} from '@/tools/microsoft_teams/types'
import { conversationMember } from '@/tools/microsoft_teams/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** The earliest date Graph accepts, which shares the whole chat history with the new member. */
const ALL_HISTORY = '0001-01-01T00:00:00Z'

export const addChatMemberTool: ToolConfig<
  MicrosoftTeamsAddChatMemberParams,
  MicrosoftTeamsAddChatMemberResponse
> = {
  id: 'microsoft_teams_add_chat_member',
  name: 'Add Microsoft Teams Chat Member',
  description:
    'Add a user to a group chat. One-on-one chats have a fixed roster, so create a group chat instead.',
  version: '1.0',
  effect: 'write',
  errorExtractor: 'nested-error-object',
  oauth: {
    required: true,
    provider: 'microsoft-teams',
  },
  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the Microsoft Teams API',
    },
    chatId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'The ID of the group chat (e.g., "19:abc123def456@thread.v2" - from chat listings)',
    },
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User ID or user principal name (e.g., "adele@contoso.com") of the user to add',
    },
    shareHistory: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Let the new member see the chat history from before they joined (default false)',
    },
  },

  outputs: {
    chatId: { type: 'string', description: 'ID of the chat' },
    membershipId: { type: 'string', description: 'ID of the new chat membership', optional: true },
    userId: { type: 'string', description: 'The user that was added' },
  },

  request: {
    url: (params) => {
      const chatId = params.chatId?.trim()
      if (!chatId) throw new Error('Chat ID is required')
      return microsoftGraphUrl(`/v1.0/chats/${safeUrlPathSegment(chatId, 'Chat ID')}/members`)
    },
    method: 'POST',
    headers: (params) => {
      if (!params.accessToken) throw new Error('Access token is required')
      return {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      }
    },
    body: (params) => {
      const user = params.userId?.trim()
      if (!user) throw new Error('User ID is required')
      return {
        ...conversationMember(user),
        ...(params.shareHistory ? { visibleHistoryStartDateTime: ALL_HISTORY } : {}),
      }
    },
  },

  transformResponse: async (response: Response, params?: MicrosoftTeamsAddChatMemberParams) => {
    const text = await response.text()
    const data = text ? JSON.parse(text) : {}
    const location = response.headers.get('location') ?? ''
    return {
      success: true,
      output: {
        chatId: params?.chatId?.trim() ?? '',
        membershipId:
          toStringOrNull(data.id) ??
          location
            .match(/\/members(?:\('([^']+)'\)|\/([^/?]+))/)
            ?.slice(1)
            .find(Boolean) ??
          null,
        userId: params?.userId?.trim() ?? '',
      },
    }
  },
}
