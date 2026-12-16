import { toBooleanFromInput, toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type { OutlookCreateReplyDraftParams, OutlookResultsResponse } from '@/tools/outlook/types'
import { outlookGraphHeaders } from '@/tools/outlook/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

interface OutlookReplyDraftResult {
  messageId: string | null
  subject: string | null
  webLink: string | null
}

export const outlookCreateReplyDraftTool: ToolConfig<
  OutlookCreateReplyDraftParams,
  OutlookResultsResponse<OutlookReplyDraftResult>
> = {
  id: 'outlook_create_reply_draft',
  name: 'Outlook Create Reply Draft',
  description:
    'Create a reply (or reply-all) draft to a message without sending it, for review or a later Send Draft',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'outlook',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token for Outlook',
    },
    messageId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the message to reply to',
    },
    replyAll: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Reply to everyone on the message instead of only the sender (default: false)',
    },
    comment: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Reply text placed above the quoted original message',
    },
  },

  request: {
    url: (params) => {
      const action = toBooleanFromInput(params.replyAll) ? 'createReplyAll' : 'createReply'
      return microsoftGraphUrl(
        `/v1.0/me/messages/${safeUrlPathSegment(params.messageId?.trim() ?? '', 'messageId', { allowSeparators: true })}/${action}`
      )
    },
    method: 'POST',
    headers: (params) => outlookGraphHeaders(params.accessToken, true),
    body: (params) => (params.comment ? { comment: params.comment } : {}),
  },

  transformResponse: async (response: Response) => {
    const draft = toRecord(await response.json())
    return {
      success: true,
      output: {
        message: 'Reply draft created successfully',
        results: {
          messageId: toStringOrNull(draft.id),
          subject: toStringOrNull(draft.subject),
          webLink: toStringOrNull(draft.webLink),
        },
      },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Success or status message' },
    results: {
      type: 'object',
      description: 'The reply draft',
      properties: {
        messageId: { type: 'string', description: 'ID of the reply draft' },
        subject: { type: 'string', description: 'Subject of the reply draft', optional: true },
        webLink: {
          type: 'string',
          description: 'Link to open the draft in Outlook',
          optional: true,
        },
      },
    },
  },
}
