import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftTeamsUpdateMessageParams,
  MicrosoftTeamsWriteResponse,
} from '@/tools/microsoft_teams/types'
import { buildMessageBody } from '@/tools/microsoft_teams/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const updateChatMessageTool: ToolConfig<
  MicrosoftTeamsUpdateMessageParams,
  MicrosoftTeamsWriteResponse
> = {
  id: 'microsoft_teams_update_chat_message',
  name: 'Update Microsoft Teams Chat Message',
  description: 'Update an existing message in a Microsoft Teams chat',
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
        'The ID of the chat containing the message (e.g., "19:abc123def456@thread.v2" - from chat listings)',
    },
    messageId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'The ID of the message to update (e.g., "1234567890123" - a numeric string from message responses)',
    },
    content: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'The new content for the message (plain text, or HTML when contentType is "html")',
    },
    contentType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Body format: "text" (default) or "html"',
    },
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the update was successful' },
    messageId: { type: 'string', description: 'ID of the updated message' },
    updatedContent: { type: 'boolean', description: 'Whether content was successfully updated' },
  },

  request: {
    url: (params) => {
      const chatId = params.chatId?.trim()
      const messageId = params.messageId?.trim()
      if (!chatId || !messageId) {
        throw new Error('Chat ID and Message ID are required')
      }
      return microsoftGraphUrl(
        `/v1.0/chats/${safeUrlPathSegment(chatId, 'Chat ID')}/messages/${safeUrlPathSegment(messageId, 'Message ID')}`
      )
    },
    method: 'PATCH',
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
      if (!params.content) {
        throw new Error('Content is required')
      }
      return { body: buildMessageBody(params.content, params.contentType) }
    },
  },

  transformResponse: async (response: Response, params?: MicrosoftTeamsUpdateMessageParams) => {
    let data: any = {}
    if (response.status !== 204 && response.headers.get('content-length') !== '0') {
      const text = await response.text()
      if (text) {
        data = JSON.parse(text)
      }
    }

    const metadata = {
      messageId: data.id || params?.messageId || '',
      chatId: params?.chatId || '',
      content: data.body?.content || params?.content || '',
      createdTime: data.createdDateTime || '',
      url: data.webUrl || '',
    }

    return {
      success: true,
      output: {
        updatedContent: true,
        metadata,
        messageId: metadata.messageId,
      },
    }
  },
}
