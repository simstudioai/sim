import { GMAIL_API_BASE } from '@/tools/gmail/utils'
import type { ToolConfig } from '@/tools/types'

interface GmailListSendAsParams {
  accessToken: string
}

interface GmailSendAsAlias {
  sendAsEmail: string
  displayName: string | null
  replyToAddress: string | null
  signature: string | null
  isPrimary: boolean
  isDefault: boolean
  treatAsAlias: boolean
  verificationStatus: string | null
}

interface GmailListSendAsResponse {
  success: boolean
  output: {
    sendAs: GmailSendAsAlias[]
  }
}

export const gmailListSendAsV2Tool: ToolConfig<GmailListSendAsParams, GmailListSendAsResponse> = {
  id: 'gmail_list_send_as_v2',
  name: 'Gmail List Send-As Aliases',
  description:
    'List the addresses the Gmail account can send from (primary address and send-as aliases)',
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
    url: () => `${GMAIL_API_BASE}/settings/sendAs`,
    method: 'GET',
    headers: (params: GmailListSendAsParams) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
  },

  /** SMTP relay settings (`smtpMsa`) are left out so relay hosts and usernames never reach outputs. */
  transformResponse: async (response: Response) => {
    const data = await response.json()
    const aliases: Array<Record<string, unknown>> = Array.isArray(data.sendAs) ? data.sendAs : []
    const sendAs = aliases.map((alias) => ({
      sendAsEmail: typeof alias.sendAsEmail === 'string' ? alias.sendAsEmail : '',
      displayName: typeof alias.displayName === 'string' ? alias.displayName : null,
      replyToAddress: typeof alias.replyToAddress === 'string' ? alias.replyToAddress : null,
      signature: typeof alias.signature === 'string' ? alias.signature : null,
      isPrimary: alias.isPrimary === true,
      isDefault: alias.isDefault === true,
      treatAsAlias: alias.treatAsAlias === true,
      verificationStatus:
        typeof alias.verificationStatus === 'string' ? alias.verificationStatus : null,
    }))
    return {
      success: true,
      output: { sendAs },
    }
  },

  outputs: {
    sendAs: {
      type: 'json',
      description:
        'Send-as addresses [{sendAsEmail, displayName, replyToAddress, signature, isPrimary, isDefault, treatAsAlias, verificationStatus}]',
    },
  },
}
