import { toArray } from '@sim/utils/object'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftTeamsListRepliesParams,
  MicrosoftTeamsListRepliesResponse,
} from '@/tools/microsoft_teams/types'
import {
  extractNextPageToken,
  resolvePageSize,
  summarizeMessages,
} from '@/tools/microsoft_teams/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listRepliesTool: ToolConfig<
  MicrosoftTeamsListRepliesParams,
  MicrosoftTeamsListRepliesResponse
> = {
  id: 'microsoft_teams_list_replies',
  name: 'List Microsoft Teams Message Replies',
  description: 'List the replies in a channel message thread',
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
    teamId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'The ID of the team (e.g., "12345678-abcd-1234-efgh-123456789012" - a GUID from team listings)',
    },
    channelId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'The ID of the channel (e.g., "19:abc123def456@thread.tacv2" - from channel listings)',
    },
    messageId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the root message whose replies to list',
    },
    top: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of replies per page (1-50, default 50)',
    },
    pageToken: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page token from a previous call (nextPageToken) to fetch the next page',
    },
  },

  outputs: {
    replies: {
      type: 'array',
      description:
        'Replies, each with id, content, sender, timestamp, messageType, attachments, from, senderId, replyToId, importance, webUrl, contentType, mentions, and reactions',
    },
    replyCount: { type: 'number', description: 'Number of replies in this page' },
    hasMore: {
      type: 'boolean',
      description: 'Whether Graph indicated additional pages beyond this response',
    },
    nextPageToken: {
      type: 'string',
      description: 'Pass as Page Token to fetch the next page; null on the last page',
      optional: true,
    },
  },

  request: {
    url: (params) => {
      const teamId = safeUrlPathSegment(params.teamId ?? '', 'Team ID')
      const channelId = safeUrlPathSegment(params.channelId ?? '', 'Channel ID')
      const messageId = safeUrlPathSegment(params.messageId ?? '', 'Message ID')
      const pageToken = params.pageToken?.trim()
      const query = [
        `$top=${resolvePageSize(params.top)}`,
        pageToken ? `$skiptoken=${encodeURIComponent(pageToken)}` : '',
      ]
        .filter(Boolean)
        .join('&')
      return microsoftGraphUrl(
        `/v1.0/teams/${teamId}/channels/${channelId}/messages/${messageId}/replies?${query}`
      )
    },
    method: 'GET',
    headers: (params) => {
      if (!params.accessToken) throw new Error('Access token is required')
      return { Authorization: `Bearer ${params.accessToken}` }
    },
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const replies = summarizeMessages(toArray(data.value))
    return {
      success: true,
      output: {
        replies,
        replyCount: replies.length,
        hasMore: Boolean(data['@odata.nextLink']),
        nextPageToken: extractNextPageToken(data['@odata.nextLink']),
      },
    }
  },
}
