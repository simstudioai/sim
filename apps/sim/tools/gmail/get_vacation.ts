import { GMAIL_API_BASE } from '@/tools/gmail/utils'
import type { ToolConfig } from '@/tools/types'

interface GmailGetVacationParams {
  accessToken: string
}

interface GmailGetVacationResponse {
  success: boolean
  output: {
    enableAutoReply: boolean
    responseSubject: string | null
    responseBodyPlainText: string | null
    responseBodyHtml: string | null
    restrictToContacts: boolean
    restrictToDomain: boolean
    startTime: string | null
    endTime: string | null
  }
}

export const gmailGetVacationV2Tool: ToolConfig<GmailGetVacationParams, GmailGetVacationResponse> =
  {
    id: 'gmail_get_vacation_v2',
    name: 'Gmail Get Vacation Settings',
    description: "Get the Gmail account's vacation auto-reply settings",
    version: '2.0.0',
    effect: 'read',

    oauth: {
      required: true,
      provider: 'google-email',
    },

    params: {
      accessToken: {
        type: 'string',
        required: true,
        visibility: 'hidden',
        description: 'Access token for Gmail API',
      },
    },

    request: {
      url: () => `${GMAIL_API_BASE}/settings/vacation`,
      method: 'GET',
      headers: (params: GmailGetVacationParams) => ({
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      }),
    },

    transformResponse: async (response: Response) => {
      const data = await response.json()
      return {
        success: true,
        output: {
          enableAutoReply: data.enableAutoReply === true,
          responseSubject: data.responseSubject ?? null,
          responseBodyPlainText: data.responseBodyPlainText ?? null,
          responseBodyHtml: data.responseBodyHtml ?? null,
          restrictToContacts: data.restrictToContacts === true,
          restrictToDomain: data.restrictToDomain === true,
          startTime: data.startTime ?? null,
          endTime: data.endTime ?? null,
        },
      }
    },

    outputs: {
      enableAutoReply: { type: 'boolean', description: 'Whether the vacation auto-reply is on' },
      responseSubject: {
        type: 'string',
        description: 'Subject line prepended to the auto-reply',
        optional: true,
      },
      responseBodyPlainText: {
        type: 'string',
        description: 'Plain-text auto-reply body',
        optional: true,
      },
      responseBodyHtml: { type: 'string', description: 'HTML auto-reply body', optional: true },
      restrictToContacts: {
        type: 'boolean',
        description: 'Whether replies go only to senders in the contacts',
      },
      restrictToDomain: {
        type: 'boolean',
        description: "Whether replies go only to senders in the account's domain",
      },
      startTime: {
        type: 'string',
        description: 'Auto-reply start time in epoch milliseconds',
        optional: true,
      },
      endTime: {
        type: 'string',
        description: 'Auto-reply end time in epoch milliseconds',
        optional: true,
      },
    },
  }
