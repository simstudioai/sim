import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR } from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpPauseAutomationEmailParams {
  apiKey: string
  workflowId: string
  workflowEmailId: string
}

export interface MailchimpPauseAutomationEmailResponse {
  success: boolean
  output: {
    success: boolean
  }
}

export const mailchimpPauseAutomationEmailTool: ToolConfig<
  MailchimpPauseAutomationEmailParams,
  MailchimpPauseAutomationEmailResponse
> = {
  id: 'mailchimp_pause_automation_email',
  name: 'Pause Mailchimp Automation Email',
  description: 'Pause one email in a classic automation',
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
    workflowId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The unique ID for the automation workflow (e.g., "abc123def4")',
    },
    workflowEmailId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The unique ID for the automation email (from Get Automation Emails)',
    },
  },

  request: {
    url: (params) =>
      buildMailchimpUrl(
        params.apiKey,
        `/automations/${safeUrlPathSegment(params.workflowId, 'workflowId')}/emails/${safeUrlPathSegment(params.workflowEmailId, 'workflowEmailId')}/actions/pause`
      ),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async () => ({ success: true, output: { success: true } }),

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Pause confirmation',
      properties: {
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
