import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftTeamsListChatsResponse,
  MicrosoftTeamsToolParams,
} from '@/tools/microsoft_teams/types'
import { extractNextPageToken, resolvePageSize } from '@/tools/microsoft_teams/utils'
import type { ToolConfig } from '@/tools/types'

export const listChatsTool: ToolConfig<MicrosoftTeamsToolParams, MicrosoftTeamsListChatsResponse> =
  {
    id: 'microsoft_teams_list_chats',
    name: 'List Microsoft Teams Chats',
    description: 'List the Microsoft Teams chats the current user is part of',
    version: '1.0',
    effect: 'read',
    assistant: { version: 1 },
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
      top: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description: 'Number of chats to return per page (1-50, default 50)',
      },
      pageToken: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Page token from a previous call (nextPageToken) to fetch the next page',
      },
    },

    outputs: {
      success: { type: 'boolean', description: 'Whether the listing was successful' },
      chats: { type: 'array', description: 'Array of chats the user is part of' },
      chatCount: { type: 'number', description: 'Total number of chats' },
      hasMore: {
        type: 'boolean',
        description: 'Whether Graph indicated additional pages beyond this response',
      },
      nextPageToken: {
        type: 'string',
        description: 'Token to pass as pageToken to fetch the next page, or null on the last page',
        optional: true,
      },
    },

    request: {
      // $top=50 is the maximum page size Graph allows for this endpoint.
      url: (params) => {
        const pageToken = params.pageToken?.trim()
        const skipToken = pageToken ? `&$skiptoken=${encodeURIComponent(pageToken)}` : ''
        return microsoftGraphUrl(`/v1.0/me/chats?$top=${resolvePageSize(params.top)}${skipToken}`)
      },
      method: 'GET',
      headers: (params) => {
        if (!params.accessToken) {
          throw new Error('Access token is required')
        }
        return {
          Authorization: `Bearer ${params.accessToken}`,
        }
      },
    },

    transformResponse: async (response: Response) => {
      const data = await response.json()

      const chats = (data.value || []).map((chat: any) => ({
        id: chat.id || '',
        topic: chat.topic ?? null,
        chatType: chat.chatType || '',
        webUrl: chat.webUrl || '',
        createdDateTime: chat.createdDateTime || '',
        lastUpdatedDateTime: chat.lastUpdatedDateTime || '',
      }))

      return {
        success: true,
        output: {
          chats,
          chatCount: chats.length,
          hasMore: Boolean(data['@odata.nextLink']),
          nextPageToken: extractNextPageToken(data['@odata.nextLink']),
        },
      }
    },
  }
