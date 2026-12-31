import { GMAIL_API_BASE } from '@/tools/gmail/utils'
import type { ToolConfig } from '@/tools/types'

interface GmailSendDraftParams {
  accessToken: string
  draftId: string
}

interface GmailSendDraftResponse {
  success: boolean
  output: {
    id: string
    threadId: string
    labelIds: string[]
  }
}

export const gmailSendDraftV2Tool: ToolConfig<GmailSendDraftParams, GmailSendDraftResponse> = {
  id: 'gmail_send_draft_v2',
  name: 'Gmail Send Draft',
  description: 'Send an existing Gmail draft to the recipients already on it',
  version: '2.0.0',
  effect: 'write',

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
    draftId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the draft to send (from Draft Email or List Drafts)',
    },
  },

  request: {
    url: () => `${GMAIL_API_BASE}/drafts/send`,
    method: 'POST',
    headers: (params: GmailSendDraftParams) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params: GmailSendDraftParams) => ({ id: String(params.draftId ?? '').trim() }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        id: data.id,
        threadId: data.threadId,
        labelIds: data.labelIds ?? [],
      },
    }
  },

  outputs: {
    id: { type: 'string', description: 'ID of the sent message' },
    threadId: { type: 'string', description: 'Thread ID of the sent message' },
    labelIds: {
      type: 'array',
      items: { type: 'string' },
      description: 'Labels on the sent message',
    },
  },
}
