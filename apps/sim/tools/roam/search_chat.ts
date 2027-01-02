import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  ROAM_CHAT_MESSAGE_OUTPUT_PROPERTIES,
  type RoamSearchChatParams,
  type RoamSearchChatResponse,
} from '@/tools/roam/types'
import {
  mapChatMessage,
  ROAM_ACCESS_TOKEN_PARAM,
  ROAM_API_BASE,
  roamHeaders,
  toOptionalInteger,
  toStringList,
} from '@/tools/roam/utils'
import type { ToolConfig } from '@/tools/types'

export const roamSearchChatTool: ToolConfig<RoamSearchChatParams, RoamSearchChatResponse> = {
  id: 'roam_search_chat',
  name: 'Roam Search Chat',
  description:
    'Full-text search over the Roam chat messages the token owner can read, across DMs, group chats, and channels. With no query, returns the most recent messages.',
  version: '1.0.0',
  effect: 'read',
  oauth: { required: true, provider: 'roam', credentialKind: 'service-account' },
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...ROAM_ACCESS_TOKEN_PARAM,
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Free-text search query; empty matches every message',
    },
    groupNames: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated group names to search within',
    },
    fromEmails: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated email addresses; only messages sent by these people',
    },
    withEmails: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated email addresses; only chats that include these people',
    },
    after: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Only messages on or after this date (YYYY-MM-DD, in the token owner's timezone)",
    },
    before: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Only messages before this date (YYYY-MM-DD, in the token owner's timezone)",
    },
    chatTypes: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated chat types to search: channel, teamRoam, address (DMs). Defaults to all.',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'relevant (default) ranks by relevance to the query; recent sorts newest first. An empty query always sorts newest first.',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Messages per page (max 200)',
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Pagination cursor from a previous response',
    },
  },

  request: {
    url: `${ROAM_API_BASE}/chat.search`,
    method: 'POST',
    headers: (params) => roamHeaders(params.accessToken),
    body: (params) => {
      const body: Record<string, unknown> = {}
      const query = params.query?.trim()
      if (query) body.query = query
      const groupNames = toStringList(params.groupNames)
      if (groupNames.length > 0) body.in = groupNames
      const fromEmails = toStringList(params.fromEmails)
      if (fromEmails.length > 0) body.from = fromEmails
      const withEmails = toStringList(params.withEmails)
      if (withEmails.length > 0) body.with = withEmails
      const after = params.after?.trim()
      if (after) body.after = after
      const before = params.before?.trim()
      if (before) body.before = before
      const chatTypes = toStringList(params.chatTypes)
      if (chatTypes.length > 0) body.chatTypes = chatTypes
      const sort = params.sort?.trim()
      if (sort) body.sort = sort
      const limit = toOptionalInteger(params.limit, 'Limit')
      if (limit !== undefined) body.limit = limit
      const cursor = params.cursor?.trim()
      if (cursor) body.cursor = cursor
      return body
    },
  },

  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        messages: toArray(data.messages).map(mapChatMessage),
        nextCursor: toStringOrNull(data.nextCursor),
      },
    }
  },

  outputs: {
    messages: {
      type: 'array',
      description: 'Matching messages',
      items: { type: 'object', properties: ROAM_CHAT_MESSAGE_OUTPUT_PROPERTIES },
    },
    nextCursor: {
      type: 'string',
      description: 'Cursor for the next page; absent when there are no more results',
      optional: true,
    },
  },
}
