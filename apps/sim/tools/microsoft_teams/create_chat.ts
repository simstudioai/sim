import type {
  MicrosoftTeamsCreateChatParams,
  MicrosoftTeamsCreateChatResponse,
} from '@/tools/microsoft_teams/types'
import type { InternalToolConfig } from '@/tools/types'

export const createChatTool: InternalToolConfig<
  MicrosoftTeamsCreateChatParams,
  MicrosoftTeamsCreateChatResponse
> = {
  id: 'microsoft_teams_create_chat',
  name: 'Create Microsoft Teams Chat',
  description:
    'Create a one-on-one or group chat with other users. Returns the existing chat when a one-on-one chat with that user already exists.',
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
    chatType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Chat type: "oneOnOne" (exactly one other member) or "group"',
    },
    members: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Comma-separated user IDs or user principal names (e.g., "adele@contoso.com") of the other members. You are added automatically.',
    },
    topic: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Chat title (group chats only)',
    },
  },

  outputs: {
    chatId: { type: 'string', description: 'ID of the created or existing chat' },
    chatType: { type: 'string', description: 'Chat type: oneOnOne or group' },
    topic: { type: 'string', description: 'Chat title', optional: true },
    webUrl: { type: 'string', description: 'Link to the chat in Teams', optional: true },
    createdTime: { type: 'string', description: 'When the chat was created', optional: true },
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      chatType: params.chatType,
      members: params.members,
      topic: params.topic ?? null,
    }),
  },
  transformResponse: async (response) => {
    const data = await response.json()
    if (!data.success) throw new Error(data.error || 'Failed to create Teams chat')
    return data
  },
}
