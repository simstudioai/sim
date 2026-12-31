import { GMAIL_API_BASE } from '@/tools/gmail/utils'
import type { ToolConfig } from '@/tools/types'

interface GmailGetProfileParams {
  accessToken: string
}

interface GmailGetProfileResponse {
  success: boolean
  output: {
    emailAddress: string
    messagesTotal: number | null
    threadsTotal: number | null
    historyId: string | null
  }
}

export const gmailGetProfileV2Tool: ToolConfig<GmailGetProfileParams, GmailGetProfileResponse> = {
  id: 'gmail_get_profile_v2',
  name: 'Gmail Get Profile',
  description:
    "Get the connected Gmail account's email address, message and thread totals, and current history ID",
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
    url: () => `${GMAIL_API_BASE}/profile`,
    method: 'GET',
    headers: (params: GmailGetProfileParams) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        emailAddress: data.emailAddress ?? '',
        messagesTotal: data.messagesTotal ?? null,
        threadsTotal: data.threadsTotal ?? null,
        historyId: data.historyId ?? null,
      },
    }
  },

  outputs: {
    emailAddress: { type: 'string', description: "The account's email address" },
    messagesTotal: { type: 'number', description: 'Total messages in the mailbox', optional: true },
    threadsTotal: { type: 'number', description: 'Total threads in the mailbox', optional: true },
    historyId: {
      type: 'string',
      description: 'Current mailbox history ID (a starting point for List History)',
      optional: true,
    },
  },
}
