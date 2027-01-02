import { toBooleanFromInput } from '@sim/utils/coerce'
import type { MailchimpAudience } from '@/tools/mailchimp/types'
import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR } from '@/tools/mailchimp/types'
import { parseJsonObjectParam } from '@/tools/shared/json-param'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpUpdateAudienceParams {
  apiKey: string
  listId: string
  audienceName?: string
  permissionReminder?: string
  contact?: string
  campaignDefaults?: string
  emailTypeOption?: string | boolean | null
  doubleOptin?: boolean | string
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
  errorExtractor: MAILCHIMP_ERROR_EXTRACTOR,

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
    permissionReminder: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Permission reminder text shown to subscribers (e.g., "You signed up for updates on our website")',
    },
    contact: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON object of the audience contact address (e.g., {"company": "Acme", "address1": "1 Main St", "city": "Atlanta", "state": "GA", "zip": "30308", "country": "US"})',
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
    doubleOptin: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Require new subscribers who join through a signup form to confirm by email. Leave unset to keep the current setting',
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

      const contact = parseJsonObjectParam(params.contact, 'Contact')
      if (contact) body.contact = contact
      const campaignDefaults = parseJsonObjectParam(params.campaignDefaults, 'Campaign defaults')
      if (campaignDefaults) body.campaign_defaults = campaignDefaults
      const doubleOptin = toBooleanFromInput(params.doubleOptin)
      if (doubleOptin !== undefined) body.double_optin = doubleOptin

      return body
    },
  },

  transformResponse: async (response: Response) => {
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
