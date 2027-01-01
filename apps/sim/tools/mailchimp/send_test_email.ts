import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR } from '@/tools/mailchimp/types'
import { parseJsonParam } from '@/tools/shared/json-param'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpSendTestEmailParams {
  apiKey: string
  campaignId: string
  testEmails: string
  sendType?: string
}

export interface MailchimpSendTestEmailResponse {
  success: boolean
  output: {
    success: boolean
  }
}

export const mailchimpSendTestEmailTool: ToolConfig<
  MailchimpSendTestEmailParams,
  MailchimpSendTestEmailResponse
> = {
  id: 'mailchimp_send_test_email',
  name: 'Send Mailchimp Test Email',
  description: 'Send a test email of a campaign to a list of addresses',
  version: '1.0.0',
  effect: 'write',
  oauth: MAILCHIMP_CREDENTIAL_OAUTH,
  errorExtractor: MAILCHIMP_ERROR_EXTRACTOR,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Mailchimp API key with server prefix',
    },
    campaignId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The unique ID for the campaign (e.g., "abc123def4")',
    },
    testEmails: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Addresses to send the test to, comma-separated or a JSON array (e.g., "me@example.com, team@example.com")',
    },
    sendType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Version to send: "html" (default) or "plaintext"',
    },
  },

  request: {
    url: (params) =>
      buildMailchimpUrl(
        params.apiKey,
        `/campaigns/${safeUrlPathSegment(params.campaignId, 'campaignId')}/actions/test`
      ),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const raw = params.testEmails
      const parsed =
        typeof raw === 'string' && !raw.trim().startsWith('[')
          ? raw.split(/[,\n]/)
          : parseJsonParam(raw, 'Test emails')
      const testEmails = Array.isArray(parsed)
        ? parsed.map((email) => String(email).trim()).filter(Boolean)
        : []
      if (testEmails.length === 0) throw new Error('Test emails must include at least one address')
      return { test_emails: testEmails, send_type: params.sendType || 'html' }
    },
  },

  transformResponse: async () => ({ success: true, output: { success: true } }),

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Test email confirmation',
      properties: {
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
