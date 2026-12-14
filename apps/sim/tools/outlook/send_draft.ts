import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type { OutlookResultsResponse, OutlookSendDraftParams } from '@/tools/outlook/types'
import { outlookGraphHeaders } from '@/tools/outlook/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const outlookSendDraftTool: ToolConfig<
  OutlookSendDraftParams,
  OutlookResultsResponse<{ messageId: string; status: string }>
> = {
  id: 'outlook_send_draft',
  name: 'Outlook Send Draft',
  description:
    'Send an existing draft (a new message, reply, reply-all, or forward draft); it is saved to Sent Items',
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
      description: 'ID of the draft message to send',
    },
  },

  request: {
    url: (params) =>
      microsoftGraphUrl(
        `/v1.0/me/messages/${safeUrlPathSegment(params.messageId?.trim() ?? '', 'messageId', { allowSeparators: true })}/send`
      ),
    method: 'POST',
    headers: (params) => outlookGraphHeaders(params.accessToken),
  },

  transformResponse: async (response: Response, params?: OutlookSendDraftParams) => {
    await response.body?.cancel()
    return {
      success: true,
      output: {
        message: 'Draft sent successfully',
        results: { messageId: params?.messageId?.trim() ?? '', status: 'sent' },
      },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Success or status message' },
    results: {
      type: 'object',
      description: 'Send result',
      properties: {
        messageId: { type: 'string', description: 'ID of the draft that was sent' },
        status: { type: 'string', description: 'Delivery status (sent)' },
      },
    },
  },
}
