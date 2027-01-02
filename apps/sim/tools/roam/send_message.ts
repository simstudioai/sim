import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { RoamSendMessageParams, RoamSendMessageResponse } from '@/tools/roam/types'
import {
  ROAM_ACCESS_TOKEN_PARAM,
  ROAM_API_BASE,
  roamChatDestination,
  roamHeaders,
  toOptionalInteger,
} from '@/tools/roam/utils'
import type { ToolConfig } from '@/tools/types'

export const roamSendMessageTool: ToolConfig<RoamSendMessageParams, RoamSendMessageResponse> = {
  id: 'roam_send_message',
  name: 'Roam Send Message',
  description:
    "Post a markdown message to a Roam chat, group, or DM as the token owner's personal bot, optionally as a thread reply or scheduled for later.",
  version: '1.0.0',
  effect: 'write',
  oauth: { required: true, provider: 'roam', credentialKind: 'service-account' },
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...ROAM_ACCESS_TOKEN_PARAM,
    chatId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Post to this existing chat. Give exactly one of chat ID, group ID, or user IDs.',
    },
    groupId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Post to this group's chat. Give exactly one of chat ID, group ID, or user IDs.",
    },
    userIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated user IDs to DM (one) or group-DM (several). Give exactly one of chat ID, group ID, or user IDs.',
    },
    text: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Message text in GitHub-flavored markdown. Mention people with <@USER_ID> and everyone in the chat with <!channel>.',
    },
    threadTimestamp: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Reply in the thread of the message with this timestamp (Unix microseconds)',
    },
    sendAt: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Schedule the message for this time (RFC 3339): in the future, within 30 days, and on a 15-minute UTC boundary (:00, :15, :30, or :45)',
    },
  },

  request: {
    url: `${ROAM_API_BASE}/chat.post`,
    method: 'POST',
    headers: (params) => roamHeaders(params.accessToken),
    body: (params) => {
      const body: Record<string, unknown> = {
        ...roamChatDestination(params),
        text: params.text,
      }
      const threadTimestamp = toOptionalInteger(params.threadTimestamp, 'Thread timestamp')
      if (threadTimestamp !== undefined) body.threadTimestamp = threadTimestamp
      const sendAt = params.sendAt?.trim()
      // Roam rejects `sync` alongside `sendAt`; without `sync` an immediate post returns no timestamp.
      if (sendAt) body.sendAt = sendAt
      else body.sync = true
      return body
    },
  },

  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        chatId: toStringOrNull(data.chatId),
        timestamp: toNumberOrNull(data.timestamp),
        threadTimestamp: toNumberOrNull(data.threadTimestamp),
        scheduledMessageId: toStringOrNull(data.scheduledMessageId),
        sendAt: toStringOrNull(data.sendAt),
      },
    }
  },

  outputs: {
    chatId: {
      type: 'string',
      description: 'ID of the chat the message was (or will be) posted to',
      optional: true,
    },
    timestamp: {
      type: 'number',
      description: 'Timestamp of the posted message; absent for a scheduled message',
      optional: true,
    },
    threadTimestamp: {
      type: 'number',
      description: 'Thread timestamp, when replying in a thread',
      optional: true,
    },
    scheduledMessageId: {
      type: 'string',
      description: 'ID of the scheduled message, when Send At was given',
      optional: true,
    },
    sendAt: {
      type: 'string',
      description: 'When the scheduled message will be sent',
      optional: true,
    },
  },
}
