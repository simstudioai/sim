import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftTeamsReactionParams,
  MicrosoftTeamsReactionResponse,
} from '@/tools/microsoft_teams/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const unsetReactionTool: ToolConfig<
  MicrosoftTeamsReactionParams,
  MicrosoftTeamsReactionResponse
> = {
  id: 'microsoft_teams_unset_reaction',
  name: 'Remove Reaction from Microsoft Teams Message',
  description: 'Remove an emoji reaction from a message in Microsoft Teams',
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
    teamId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'The ID of the team for channel messages (e.g., "12345678-abcd-1234-efgh-123456789012" - a GUID)',
    },
    channelId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'The ID of the channel for channel messages (e.g., "19:abc123def456@thread.tacv2")',
    },
    chatId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'The ID of the chat for chat messages (e.g., "19:abc123def456@thread.v2")',
    },
    messageId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'The ID of the message (e.g., "1234567890123" - a numeric string from message responses)',
    },
    reactionType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The emoji reaction to remove (e.g., ❤️, 👍, 😊)',
    },
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the reaction was removed successfully' },
    reactionType: { type: 'string', description: 'The emoji that was removed' },
    messageId: { type: 'string', description: 'ID of the message' },
  },

  request: {
    url: (params) => {
      const messageId = params.messageId?.trim()
      if (!messageId) {
        throw new Error('Message ID is required')
      }

      // Check if it's a channel or chat message
      if (params.teamId && params.channelId) {
        const teamId = params.teamId.trim()
        const channelId = params.channelId.trim()
        return microsoftGraphUrl(
          `/v1.0/teams/${safeUrlPathSegment(teamId, 'Team ID')}/channels/${safeUrlPathSegment(channelId, 'Channel ID')}/messages/${safeUrlPathSegment(messageId, 'Message ID')}/unsetReaction`
        )
      }
      if (params.chatId) {
        const chatId = params.chatId.trim()
        return microsoftGraphUrl(
          `/v1.0/chats/${safeUrlPathSegment(chatId, 'Chat ID')}/messages/${safeUrlPathSegment(messageId, 'Message ID')}/unsetReaction`
        )
      }

      throw new Error('Either (teamId and channelId) or chatId is required')
    },
    method: 'POST',
    headers: (params) => {
      if (!params.accessToken) {
        throw new Error('Access token is required')
      }
      return {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      }
    },
    body: (params) => {
      if (!params.reactionType) {
        throw new Error('Reaction type is required')
      }
      return {
        reactionType: params.reactionType,
      }
    },
  },

  transformResponse: async (_response: Response, params?: MicrosoftTeamsReactionParams) => {
    // unsetReaction returns 204 No Content on success
    return {
      success: true,
      output: {
        success: true,
        reactionType: params?.reactionType || '',
        messageId: params?.messageId || '',
        metadata: {
          messageId: params?.messageId || '',
          teamId: params?.teamId,
          channelId: params?.channelId,
          chatId: params?.chatId,
        },
      },
    }
  },
}
