import { createLogger } from '@sim/logger'
import { toBooleanFromInput } from '@sim/utils/coerce'
import type { MailchimpAudience } from '@/tools/mailchimp/types'
import { buildMailchimpUrl, handleMailchimpError } from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const logger = createLogger('MailchimpUpdateAudience')

export interface MailchimpUpdateAudienceParams {
  apiKey: string
  listId: string
  audienceName?: string
  contact?: string
  permissionReminder?: string
  campaignDefaults?: string
  emailTypeOption?: string | boolean | null
}

export interface MailchimpUpdateAudienceResponse {
  success: boolean
  output: {
    list: MailchimpAudience
    list_id: string
    success: boolean
  }
}

export const mailchimpUpdateAudienceTool: ToolConfig<
  MailchimpUpdateAudienceParams,
  MailchimpUpdateAudienceResponse
> = {
  id: 'mailchimp_update_audience',
  name: 'Update Audience in Mailchimp',
  description: 'Update an existing audience (list) in Mailchimp',
  version: '1.0.0',
  effect: 'write',
  oauth: MAILCHIMP_CREDENTIAL_OAUTH,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Mailchimp API key with server prefix',
    },
    listId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The unique ID for the audience/list (e.g., "abc123def4")',
    },
    audienceName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'The name of the audience/list (e.g., "Newsletter Subscribers")',
    },
    contact: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON object of contact information (e.g., {"company": "Acme", "address1": "123 Main St", "city": "NYC", "state": "NY", "zip": "10001", "country": "US"})',
    },
    permissionReminder: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Permission reminder text shown to subscribers (e.g., "You signed up for updates on our website")',
    },
    campaignDefaults: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON object of default campaign settings (e.g., {"from_name": "Acme", "from_email": "news@acme.com"})',
    },
    emailTypeOption: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Whether the audience supports multiple email formats ("true" or "false"). Leave unset to keep the current setting',
    },
  },

  request: {
    url: (params) =>
      buildMailchimpUrl(params.apiKey, `/lists/${safeUrlPathSegment(params.listId, 'listId')}`),
    method: 'PATCH',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const body: Record<string, unknown> = {}

      if (params.audienceName) body.name = params.audienceName
      if (params.permissionReminder) body.permission_reminder = params.permissionReminder
      if (params.emailTypeOption != null && String(params.emailTypeOption).trim() !== '') {
        const emailTypeOption = toBooleanFromInput(params.emailTypeOption)
        if (emailTypeOption === undefined) {
          throw new Error('emailTypeOption must be "true" or "false"')
        }
        body.email_type_option = emailTypeOption
      }

      if (params.contact) {
        try {
          body.contact = JSON.parse(params.contact)
        } catch {
          throw new Error('contact must be valid JSON')
        }
      }

      if (params.campaignDefaults) {
        try {
          body.campaign_defaults = JSON.parse(params.campaignDefaults)
        } catch (error) {
          logger.warn('Failed to parse campaign defaults', { error })
        }
      }

      return body
    },
  },

  transformResponse: async (response: Response) => {
    if (!response.ok) {
      const data = await response.json()
      handleMailchimpError(data, response.status, 'update_audience')
    }

    const data = await response.json()

    return {
      success: true,
      output: {
        list: data,
        list_id: data.id,
        success: true,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Updated audience data',
      properties: {
        list: { type: 'object', description: 'Updated audience/list object' },
        list_id: { type: 'string', description: 'List ID' },
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
