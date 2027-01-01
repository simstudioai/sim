import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR } from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpGetAutomationEmailsParams {
  apiKey: string
  workflowId: string
}

export interface MailchimpGetAutomationEmailsResponse {
  success: boolean
  output: {
    emails: Record<string, unknown>[]
    total_items: number
  }
}

export const mailchimpGetAutomationEmailsTool: ToolConfig<
  MailchimpGetAutomationEmailsParams,
  MailchimpGetAutomationEmailsResponse
> = {
  id: 'mailchimp_get_automation_emails',
  name: 'Get Mailchimp Automation Emails',
  description:
    'List the emails in a classic automation, including the IDs needed to queue subscribers',
  version: '1.0.0',
  effect: 'read',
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
  },

  request: {
    url: (params) =>
      buildMailchimpUrl(
        params.apiKey,
        `/automations/${safeUrlPathSegment(params.workflowId, 'workflowId')}/emails`
      ),
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const emails = data.emails ?? []
    return {
      success: true,
      output: { emails, total_items: data.total_items ?? emails.length },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Automation emails',
      properties: {
        emails: {
          type: 'array',
          description: 'Emails in the automation',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Workflow email ID' },
              workflow_id: { type: 'string', description: 'Automation ID', optional: true },
              position: {
                type: 'number',
                description: 'Position of the email in the automation',
                optional: true,
              },
              status: { type: 'string', description: 'Email status', optional: true },
              emails_sent: { type: 'number', description: 'Emails sent so far', optional: true },
              send_time: {
                type: 'string',
                description: 'Last send time (ISO 8601)',
                optional: true,
              },
              settings: {
                type: 'json',
                description: 'Settings (subject_line, title, from_name, reply_to, ...)',
                optional: true,
              },
              delay: {
                type: 'json',
                description: 'Delay settings (amount, type, direction, action, full_description)',
                optional: true,
              },
              report_summary: {
                type: 'json',
                description: 'Opens and clicks summary',
                optional: true,
              },
            },
          },
        },
        total_items: { type: 'number', description: 'Total number of emails in the automation' },
      },
    },
  },
}
