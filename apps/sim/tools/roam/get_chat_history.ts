import { toBooleanFromInput, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  ROAM_CHAT_MESSAGE_OUTPUT_PROPERTIES,
  type RoamGetChatHistoryParams,
  type RoamGetChatHistoryResponse,
} from '@/tools/roam/types'
import {
  mapChatMessage,
  ROAM_ACCESS_TOKEN_PARAM,
  ROAM_API_BASE,
  roamChatDestination,
  roamHeaders,
  setQueryParam,
  toOptionalInteger,
} from '@/tools/roam/utils'
import type { ToolConfig } from '@/tools/types'

export const roamGetChatHistoryTool: ToolConfig<
  RoamGetChatHistoryParams,
  RoamGetChatHistoryResponse
> = {
  id: 'roam_get_chat_history',
  name: 'Roam Get Chat History',
  description:
    'Read messages from one Roam chat, given by chat ID, group ID, or the user IDs of a DM, or the replies in one of its threads. Newest first unless a start time is given.',
  version: '1.0.0',
  effect: 'read',
  oauth: { required: true, provider: 'roam', credentialKind: 'service-account' },
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...ROAM_ACCESS_TOKEN_PARAM,
    chatId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'The chat to read. Give exactly one of chat ID, group ID, or user IDs.',
    },
    groupId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'The group whose chat to read. Give exactly one of chat ID, group ID, or user IDs.',
    },
    userIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated user IDs of a DM or multi-person DM to read. Give exactly one of chat ID, group ID, or user IDs.',
    },
    threadTimestamp: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Read the replies to the message with this timestamp (Unix microseconds)',
    },
    after: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Only messages after this time (YYYY-MM-DD or RFC 3339; dates are in the token owner's timezone)",
    },
    before: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only messages before this time (YYYY-MM-DD or RFC 3339). Defaults to now.',
    },
    ascending: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'true returns oldest first, false newest first. When omitted, oldest first if after is set and newest first otherwise. Send the same value on every page.',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Messages per page (default 10, max 200)',
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Pagination cursor from a previous response',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(`${ROAM_API_BASE}/chat.history`)
      const destination = roamChatDestination(params)
      if ('userIds' in destination) {
        for (const userId of destination.userIds) url.searchParams.append('userIds', userId)
      } else if ('chatId' in destination) {
        url.searchParams.set('chatId', destination.chatId)
      } else {
        url.searchParams.set('groupId', destination.groupId)
      }
      setQueryParam(
        url,
        'threadTimestamp',
        toOptionalInteger(params.threadTimestamp, 'Thread timestamp')
      )
      setQueryParam(url, 'after', params.after)
      setQueryParam(url, 'before', params.before)
      setQueryParam(url, 'ascending', toBooleanFromInput(params.ascending))
      setQueryParam(url, 'limit', toOptionalInteger(params.limit, 'Limit'))
      setQueryParam(url, 'cursor', params.cursor)
      return url.toString()
    },
    method: 'GET',
    headers: (params) => roamHeaders(params.accessToken),
  },

  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        chatId: toStringOrNull(data.chatId) ?? '',
        messages: toArray(data.messages).map(mapChatMessage),
        nextCursor: toStringOrNull(data.nextCursor),
        threadTimestamp: toNumberOrNull(data.threadTimestamp),
      },
    }
  },

  outputs: {
    chatId: { type: 'string', description: 'The chat ID' },
    messages: {
      type: 'array',
      description: 'Messages on this page',
      items: { type: 'object', properties: ROAM_CHAT_MESSAGE_OUTPUT_PROPERTIES },
    },
    nextCursor: {
      type: 'string',
      description: 'Cursor for the next page; absent on the last page',
      optional: true,
    },
    threadTimestamp: {
      type: 'number',
      description: 'The thread being read, when reading a thread',
      optional: true,
    },
  },
}
